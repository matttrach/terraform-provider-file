# shellcheck shell=bash
#
# The .dev product map: every use case in product-map/use-cases.tsv is covered by at least one
# example group tagged usecase:<id>, and every usecase tag names a listed use case.

Describe 'the .dev product map'
  USE_CASES="${DEV_SPEC_ROOT}/product-map/use-cases.tsv"

  use_case_ids() {
    awk -F '\t' 'NR > 1 && NF { print $1 }' "${USE_CASES}"
  }

  # The use case tags on example groups, one per line, from every spec but this one.
  tagged_ids() {
    find "${DEV_SPEC_ROOT}/spec" -name '*_spec.sh' ! -name 'product_map_spec.sh' -exec cat {} + \
      | sed -n "s/^ *\(Describe\|Context\) .* usecase:\([a-z0-9-]*\).*/\2/p" | sort -u
  }

  untested_use_cases() {
    comm -23 <(use_case_ids | sort -u) <(tagged_ids)
  }

  unknown_use_case_tags() {
    comm -13 <(use_case_ids | sort -u) <(tagged_ids)
  }

  malformed_rows() {
    awk -F '\t' 'NR == 1 && $0 != "id\tuse case" { print "header: " $0 }
      NR > 1 && NF && (NF != 2 || $1 !~ /^[a-z0-9-]+$/ || $2 == "") { print NR ": " $0 }' "${USE_CASES}"
  }

  duplicate_ids() {
    use_case_ids | sort | uniq -d
  }

  It 'has a use case list with at least one use case'
    When call use_case_ids
    The status should be success
    The output should not eq ''
  End

  It 'lists each use case once, as an id and a description'
    When call eval 'malformed_rows && duplicate_ids'
    The status should be success
    The output should eq ''
  End

  It 'covers every use case with at least one example group'
    When call untested_use_cases
    The status should be success
    The output should eq ''
  End

  It 'tags example groups only with listed use cases'
    When call unknown_use_case_tags
    The status should be success
    The output should eq ''
  End
End
