# Find dead code

`npm run knip` finds the exports that nothing imports, so look for what it cannot see: options that no caller sets,
branches that cannot happen, fields that nobody reads, tests of behaviour that is gone, and two helpers that do the same.
For each one, search the scripts, the prompts and the docs too before you give it, because a person can have scripts on
the functions of the kit. At most five findings, the largest deletion first.
