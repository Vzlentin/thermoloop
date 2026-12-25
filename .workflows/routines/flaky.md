# Find flaky tests

Read the failed and repeated runs of CI with `gh run list` and `gh run view --log-failed`. Then run the test files that
wait on time, processes or locks ten times each, one file at a time. Give each test that failed at least once with no
change of the code, with how often it failed and the root cause. A longer timeout or a retry is not a root cause.
