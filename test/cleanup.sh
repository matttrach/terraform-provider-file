#!/bin/bash

# Removes AWS resources left behind by the large tier (test/e2e/relay), found by their Id tag.
# TestRelay runs it automatically when destroying the relay fails, and release CI runs it after
# every large run. Run it by hand with the Id the test logs ("resources tagged Id=..."); a prefix
# also works, so `./test/cleanup.sh "$IDENTIFIER"` clears every run that used that IDENTIFIER.
#
# Usage: AWS_REGION=us-west-2 ./test/cleanup.sh <id or id prefix>
# Needs: leftovers and aws (both in the nix dev shell) and AWS credentials in the environment.
# Exits 1 when resources or key pairs remain after the retries, or when they can't be listed, so
# callers can tell.
cleanup_id="$1"
if [ -z "$cleanup_id" ]; then
  echo "No cleanup Id provided. Exiting."
  exit 1
fi
echo "Starting cleanup for Id: $cleanup_id"
IDENTIFIER="$cleanup_id"
AWS_REGION="${AWS_REGION:-${AWS_DEFAULT_REGION:-us-west-2}}"
max_attempts=3
failed=0

# Prints the leftovers whose Id tag matches $1, without the AccessDenied lines (leftovers checks
# every service, and the role may not read some of them). Fails when leftovers fails for any other
# reason, so a listing that never ran is not mistaken for "nothing left".
find_leftovers() {
  local listed errors status
  errors="$(mktemp)" || return 1
  listed="$(leftovers -d --iaas=aws --aws-region="$AWS_REGION" --filter="Id:$1" 2>"$errors")"
  status=$?
  cat "$errors" >&2
  if [ "$status" -ne 0 ] && ! grep -q 'AccessDenied' - "$errors" <<<"$listed"; then
    rm -f "$errors"
    echo "Warning: leftovers failed (exit $status) while listing resources with Id $1." >&2
    return 1
  fi
  rm -f "$errors"
  grep -v 'AccessDenied' <<<"$listed" || true
}

# Prints the Ids of the key pairs whose Id tag starts with $1, one per line; fails if they cannot be
# listed. describe-key-pairs is used rather than the tagging API, which can list deleted key pairs
# for a while.
find_key_pairs() {
  local listed
  listed="$(aws ec2 describe-key-pairs --region "$AWS_REGION" --no-cli-pager \
    --filters "Name=tag:Id,Values=$1*" --query 'KeyPairs[].KeyPairId' --output text)" || return 1
  echo "$listed" | tr '\t' '\n'
}

if ! resources_to_clear="$(find_leftovers "$IDENTIFIER")"; then
  failed=1
fi
resources_ids="$(echo "$resources_to_clear" | awk -F"Id:" '{print $2}' | awk -F"," '{print $1}' | awk -F")" '{print $1}' | sort | uniq)"

echo "   resources found:"
while IFS= read -r r; do
  echo "    $r"
done <<<"$resources_to_clear"

echo "   resources ids:"
for r in $resources_ids; do
  echo "    $r"
done

if [ -z "$resources_ids" ]; then resources_ids=$IDENTIFIER; fi

for id in $resources_ids; do
  echo "Clearing leftovers with Id $id in $AWS_REGION..."
  attempts=0
  if ! resources_to_clear="$(find_leftovers "$id")"; then
    failed=1
  fi
  while [ -n "$resources_to_clear" ] && [ $attempts -lt $max_attempts ]; do
    echo -e "found these resources to clear:\n $resources_to_clear\n"
    leftovers --iaas=aws --aws-region="$AWS_REGION" --filter="Id:$id" --no-confirm | grep -v 'AccessDenied' || true
    sleep 10
    if ! resources_to_clear="$(find_leftovers "$id")"; then
      failed=1
    fi
    if [ -n "$resources_to_clear" ]; then
      echo "Some resources failed to clear, retrying in $((attempts * 10)) seconds..."
    fi
    sleep $((attempts * 10))
    attempts=$((attempts + 1))
  done

  if [ -n "$resources_to_clear" ]; then
    echo "Warning: Failed to clear all resources after $max_attempts attempts."
    failed=1
  fi

  # leftovers can miss key pairs, so remove the relay's temporary key pair by its Id tag.
  echo "Clearing out key pairs if they were missed..."
  attempts=0
  while true; do
    if ! key_ids="$(find_key_pairs "$id")"; then
      echo "Warning: could not list key pairs whose Id tag starts with $id."
      failed=1
      break
    fi
    if [ -z "$key_ids" ]; then
      break
    fi
    if [ $attempts -ge $max_attempts ]; then
      echo "Warning: Failed to remove key pairs after $max_attempts attempts: $key_ids"
      failed=1
      break
    fi
    for key_id in $key_ids; do
      echo "   removing ec2 key pair $key_id..."
      aws ec2 delete-key-pair --region "$AWS_REGION" --key-pair-id "$key_id" || true
    done
    sleep $((attempts * 10))
    attempts=$((attempts + 1))
  done
done

if [ $failed -ne 0 ]; then
  echo "Cleanup incomplete: some resources whose Id tag starts with $cleanup_id remain."
  exit 1
fi
echo "Cleanup completed."
