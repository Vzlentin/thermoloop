# Hold CI under 5 minutes

Read the times of the last runs with `gh run list` and `gh run view`. When the slowest job of the last run on `main` is
under 5 minutes, give an empty list. Else find what takes the time: measure single test files, one at a time, because
this machine is small and busy. Give at most three findings, the largest saving first, each with the time that you
measured and the time that it can save. A finding must not remove a test or weaken what it checks.
