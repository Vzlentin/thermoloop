# Fuzz the codebase

Find inputs that break what the code or `docs/design.md` promises. Pick two or three places with a large input space and
a clear property, such as a parser, a round trip, or a script that must make the same calls after a restart. Prefer
places that earlier rounds did not cover. Write the properties and run them with many random inputs. Reduce each failure
to its smallest input. Give at most five findings, the worst first.
