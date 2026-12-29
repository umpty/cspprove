# Brief

| Field | Value |
|---|---|
| Size | tool |
| Blueprint | [security-tool.md](https://github.com/umpty/handbook/blob/main/blueprints/security-tool.md) and [cli.md](https://github.com/umpty/handbook/blob/main/blueprints/cli.md) |
| Stack | ts |
| Owner | ssl |

## Problem

A content security policy is switched on late, because nobody knows what it will break. Tools that write a policy watch a crawl and describe what they saw. Nothing then switches the policy on, runs the checks the team already trusts, and says in which browsers and for which pages it held. And nothing shows which words of the policy can be left out: a policy collects sources that nobody removes, and every source is a way in.

## Users

Developers and security people who have a site, a staging copy of it and Playwright scripts that walk through it, and who want to enforce a policy or tighten one that exists. They have Node, and run it on a machine or in a pipeline.

## Prior art

Run on one small site made for the purpose (7 pages, four origins on 127.0.0.1 and localhost, an inline script, an inline handler, a font, a picture that fails no script), in a container with Node 24 and Chromium.

| Tool | Used or read | Gets right | Gets wrong | We take |
|---|---|---|---|---|
| csp-analyser 1.3.1 | Used: `crawl` of the site | Builds a policy from what a browser refused in a deny-all report-only run. Nine export formats, hashes, nonces, sessions. It found 5 refusals | It visited 1 page of 7, because the pages are not linked and its depth is one. It never switches the policy on and never runs your scripts, so it cannot say that the site works under it. It does not say which sources are needed. Chromium only. Native module that needs a build step | Nothing: it writes policies, this proves them |
| csp_evaluator 1.1.8 | Used as a library on four policies | Knows the ways around a policy: it flagged `'unsafe-inline'` as high and a nonce shorter than 8 characters | Judges text and not the site. Does not know what the site needs | The findings for the weakness of a policy, as a library |
| Csper, Report URI | Read, their manuals | Reports from real visitors | A service that gets a copy of the reports, and visitors' extensions add noise | Nothing |
| Laboratory, CSP extensions | Read | Quick on one page | One page, by hand | Nothing |
| Playwright `bypassCSP` | Read, its manual | A switch that turns the policy off for a context | The wrong way round: tests run with the policy off unless somebody looks | Playwright itself, as the thing that runs the scripts |

## What makes this one worth using

1. **It proves, in the browsers, for what the scripts visit.** It runs your own Playwright scripts twice, without the policy and with it enforced, in Chromium, Firefox and WebKit. Whatever the policy refuses is listed, also when every script still passes. The verdict says for how many scripts and pages it holds, and never says it works for a page that no script visited.
2. **It proves that nothing can be left out.** It takes sources out in groups, runs again, and repeats each run before it leaves a source out. What it ends with is the smallest policy under which the scripts pass, and the sources that were needed were each tried alone.

## Stack

TypeScript on Node ([stack.md](https://github.com/umpty/handbook/blob/main/stack.md), step 2): the scripts are Playwright scripts, and Playwright is a Node library first. cspprove has one dependency that ships, the evaluator of Google (Apache-2.0), which has no dependencies of its own. Playwright itself is the one of the project that is tested: its version decides which browsers run. A hook is loaded into the process of the scripts and uses the public API only (`launch`, `newContext`, `route`, `addInitScript`, `exposeBinding`). Python and Rust were ruled out because the scripts cannot be run from them.

## Scope

- `run` runs the scripts without and with the policy in each browser, one at a time, and compares.
- `shrink` does that and then takes out sources until nothing can go.
- `check` reads a policy as text and says what is known about it.
- The site is one origin. A site that is not on this machine is refused unless it is named with `--allow-host` or the run says `--production`.
- The policy is enforced as a header, on every page of the site that a script loads. The policy of the site itself is taken out first, and the run says so.
- Everything the policy refused is listed with its page, the script that saw it and the browsers.
- A list of pages (`--pages`) turns pages that no script visits into a named gap that the exit code shows.
- Text for people, JSON for programs, a coverage file, exit codes for a pipeline.

## Non goals

- A crawler. Pages are what the scripts visit, and a list of pages names the gaps.
- Writing a policy from a crawl: csp-analyser does that.
- Writing the scripts, collecting reports of visitors, changing the server.
- Service workers, which are blocked, and workers of other sites. The script of a worker of the site gets the policy. What a worker refuses is reported by Chromium and Firefox, and not by WebKit, where a worker is not proven.
- Report-only policies, and more than one policy at a time.
- A policy delivered in a `<meta>` element: the policy of the site in it is taken out, and the policy under test is delivered as a header.
- Documents that a script builds with `setContent` or a `data:` address: they do not come from the site, carry no header and are not counted as pages.

## Updates

As the template: `npm install --global --allow-remote=root` from the release, and again for the next version. Nothing is stored between runs. A run keeps its files in a folder of the operating system for temporary files, and removes them at the end. The report goes to the folder named with `--out`, readable by the owner only.

## How a document or script comes in without the policy

Every way found, and what covers it in each browser. `answered` means the hook put the policy on the answer, `reported` means that the browser reports its refusals to the listener of cspprove, `not proven` means that the run says so. The test column names a test that fails when the cell stops being true: `test/table.test.ts` reads this table, requires each name to be a test, and requires every cell to be one of the three words.

| Way in | Chromium | Firefox | WebKit | Test |
|---|---|---|---|---|
| top page of the site | answered | answered | answered | a policy that lets every script pass |
| frame of the site | answered | answered | answered | a refusal on redirframe |
| page after a redirect | answered | answered | answered | a refusal on form |
| new tab, popup | answered | answered | answered | a link that opens a new tab works |
| site page in object or embed | answered | not proven | answered | a refusal on obj |
| frame that a script writes, page rewritten, events stopped | reported | reported | reported | a refusal on written |
| frame of srcdoc, blob or data | reported | reported | reported | a frame with its own document is looked at |
| script of a dedicated worker, same site | answered | answered | answered | a worker with a script of the site |
| shared worker or worker from a blob | reported | reported | not proven | a shared worker from a blob |
| script of the site that redirects | answered | answered | answered | a script of the site that redirects to another origin |
| page the hook did not answer (route of the script, cleared routes) | not proven | not proven | not proven | a script that clears the routes is not proven |
| browser started elsewhere (connect) | not proven | not proven | not proven | a script that answers a page of the site by itself |
| redirect that repeats the request (307, 308) | not proven | not proven | not proven | a redirect that repeats the request is not proven |
| page too large to take a meta policy out of | not proven | not proven | not proven | an empty answer is no page that is too large |
| frame that may not be framed (`frame-ancestors`) | reported | reported | reported | a frame that may not be framed |
| service workers | blocked | blocked | blocked | the browsers one after the other |

## Budgets

| Budget | Target | Measured by |
|---|---|---|
| Start of `cspprove --version` | under 200 ms | `node bench/start.ts` after `make build`: median 87 to 128 ms, slowest 258 ms, on a busy machine (load 20 to 30) |
| Tries of `shrink` | fewer than the number of sources when little is needed | the test `asks few times when little is needed` |
| A run adds nothing the scripts do not do | one run per browser, plus one canary page | by construction: one `playwright test` per browser and per try |

## Entry points

| Entry | Defence |
|---|---|
| Arguments | Parsed into one typed value. Unknown options, prefixes, a second command and bad numbers are refused with exit 2. A password in the site address is refused and never repeated |
| `--site` | One origin: no path, query, fragment or user. The address it resolves to is looked at: loopback is local, anything else needs `--allow-host` or `--production`. Checked once, before any script runs |
| The policy file | At most 64 KiB, one policy, no control or invisible characters, no report-only |
| `--pages`, `--config` | At most 1 MiB. A page of another origin is refused |
| The scripts | Run as code with your rights, as `playwright test` does. They are yours. The browser that they start gets the policy, whatever the script asks for |
| Responses of the site | Read for a meta policy, which is taken out, and for nonces (the first 256 KiB). A page that announces more than 64 MiB is not served. One that does not announce its length is read whole (issue open). Refusals are written once per page, address and directive, at most 2000 per process, page loads at most 20000, and the rest is said and makes the run unproven |
| Playwright's report and the events file | Parsed into typed values. A file that is too large or missing is a run that did not finish, never an empty result |
| Reports of the browsers | The listener is on 127.0.0.1 only, takes at most 64 KiB a report and 2000 reports a run, and reads the address of a page and what was refused, cleaned like all addresses |
| Output | Addresses lose user, query and fragment. Long mixed path segments become `:id`. Cookies and tokens in messages are hidden. Control and invisible characters are written out. All of it goes through one module |

What it does not defend against: scripts that act on a site. It does what they do, so against a site that is not a test site it needs `--production`.

## Deviations

- A redirect of the site is answered with a page that sends the browser on to the same address, in both runs and every browser, because Playwright does not hand the request after a redirect to a route and WebKit cannot answer a redirect. `page.goto` is wrapped so that it returns when the last page is there. A 307 or 308 repeats the request as a GET: not proven.
- Linux and macOS only, so `.github/platforms` has no Windows. The runner of the scripts is stopped by its process group, which Windows does not have, and the tests use `pgrep`, links and file modes. A later slice can bring it.
- `run` does not stop and resume: a run is short, and its parts (without, with, canary) are fast. A run that is stopped by a signal leaves nothing behind. After `kill -9` the temporary folder and the browser profiles stay, and the browsers go on until the scripts end: the time limit lives in the process that was killed.
- No rate limit or user agent of its own: it sends no requests itself. The browser sends what the scripts make it send, and the hook only changes the answers.
- The audit trail is the report: pages, refusals and scripts per browser, and nothing about single requests.

## Done

- The fixture site is judged right in three browsers: a refused picture that fails no script is listed, a source that one page in seven needs is not left out, a script that asks for `bypassCSP` is still enforced, a site that is not local is refused, a cookie and a token never reach the output or the files.
- A test fails when a safety check is taken out: the guard of the site, the cleaning of addresses and messages, the enforcement of the policy against `bypassCSP`, the list of refusals, the exit codes, the repeat of `shrink`, the order of nonces and `'unsafe-inline'`.
- README commands were run in a clean container.
