# Contributing

This project follows the [umpty handbook](https://github.com/umpty/handbook). Read `process.md` there before the first change.

```sh
make check
```

runs the lint, tests and audit of CI. `make fmt` formats. A change is ready when `make check` passes.

## Requirements

- Node 26
- make and jq
- `make setup` installs the rest
- `make test` downloads Chromium. On a worker of GitHub (`CI` set) it downloads Firefox and WebKit as well, and the tests run in all three. The browsers run headless and silent, one at a time

## Deviations

- The tests that start a browser take minutes, and give each script 20 seconds to settle, because the tests have to pass on a machine with a load of 100.
- Coverage counts the hook that is loaded into the process of the scripts (`src/preload.ts`) through the coverage of the child processes.

## Measuring

`node bench/start.ts` measures the start time after `make build`.

## Proving it on real applications

`make prove` starts memos, gitea, forgejo and linkding one after the other in containers, signs in with a script, runs `run` and `shrink` in three browsers, and then puts the smallest policy as a header in front of the application and runs the same scripts without cspprove: no browser may report a refusal. It needs Docker, takes about an hour, and keeps the code, the results and the browsers' work in a Docker volume that it removes at the end. Set `APPS=memos` to take one.
