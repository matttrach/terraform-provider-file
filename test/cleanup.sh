#!/bin/bash

# Removes AWS resources left behind by the large tier (test/e2e/relay), found by their Id tag.
# TestRelay runs it automatically when destroying the relay fails, and release CI runs it after
# every large run. Run it by hand with the Id the test logs ("resources tagged Id=..."); a prefix
# also works, so `./test/cleanup.sh "$IDENTIFIER"` clears every run that used that IDENTIFIER.
#
# Usage: AWS_REGION=us-west-2 ./test/cleanup.sh <id or id prefix>
# Needs: leftovers, aws, jq (all in the nix dev shell) and AWS credentials in the environment.
cleanup_id="$1"
if [ -z "$cleanup_id" ]; then
  echo "No cleanup Id provided. Exiting."
  exit 1
fi
echo "Starting cleanup for Id: $cleanup_id"
IDENTIFIER="$cleanup_id"
AWS_REGION="${AWS_REGION:-${AWS_DEFAULT_REGION:-us-west-2}}"
max_attempts=3

find_leftovers() {
  leftovers -d --iaas=aws --aws-region="$AWS_REGION" --filter="Id:$1" | grep -v 'AccessDenied' || true
}

resources_to_clear="$(find_leftovers "$IDENTIFIER")"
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
  resources_to_clear="$(find_leftovers "$id")"
  while [ -n "$resources_to_clear" ] && [ $attempts -lt $max_attempts ]; do
    echo -e "found these resources to clear:\n $resources_to_clear\n"
    leftovers --iaas=aws --aws-region="$AWS_REGION" --filter="Id:$id" --no-confirm | grep -v 'AccessDenied' || true
    sleep 10
    resources_to_clear="$(find_leftovers "$id")"
    if [ -n "$resources_to_clear" ]; then
      echo "Some resources failed to clear, retrying in $((attempts * 10)) seconds..."
    fi
    sleep $((attempts * 10))
    attempts=$((attempts + 1))
  done

  if [ -n "$resources_to_clear" ]; then
    echo "Warning: Failed to clear all resources after $max_attempts attempts."
  fi

  # leftovers can miss key pairs, so remove the relay's temporary key pair by its Id tag.
  echo "Clearing out key pairs if they were missed..."
  attempts=0
  while [ $attempts -lt $max_attempts ]; do
    while read -r key_id; do
      if [ -z "$key_id" ]; then
        continue
      fi
      echo "   removing ec2 key pair $key_id..."
      aws ec2 delete-key-pair --region "$AWS_REGION" --key-pair-id "$key_id" || true
    done <<<"$(aws resourcegroupstaggingapi get-resources --region "$AWS_REGION" --no-cli-pager --resource-type-filters "ec2:key-pair" --tag-filters "Key=Id,Values=$id" | jq -r '.ResourceTagMappingList[]?.ResourceARN' | awk -F'/' '{print $2}')"
    sleep $((attempts * 10))
    attempts=$((attempts + 1))
  done
done

echo "Cleanup completed."
