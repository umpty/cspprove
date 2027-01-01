<img src=".github/logo.svg" width="72" height="72" alt="">

# cspprove

Proves that a site still works under a content security policy, and which parts of the policy it can do without, by running your own Playwright scripts.

Not released yet.

## Install and update

```sh
npm install --global --allow-remote=root https://github.com/umpty/cspprove/releases/latest/download/cspprove.tgz
```

Run the same command again to update. It runs on Linux and macOS. It needs Node 26, and the project of your scripts needs `@playwright/test` 1.66 and its browsers: `npx playwright install chromium firefox webkit`. cspprove runs the Playwright of your project, so the browsers are the ones your scripts already use.

## Usage

```sh
cspprove run --site http://127.0.0.1:3000 --policy policy.txt --scripts e2e/
```

`policy.txt` has the value of one `Content-Security-Policy` header. `--site` is the site your scripts visit, as one origin. Every script runs twice in each browser, without the policy and with it enforced on every page of the site:

```
site     http://127.0.0.1:3000 (local)
policy   policy.txt, 11 sources

chromium  without policy 7 of 7 pass   with policy 6 of 7 pass
firefox   without policy 7 of 7 pass   with policy 6 of 7 pass
webkit    without policy 7 of 7 pass   with policy 6 of 7 pass

fails under the policy
  checkout.spec.ts:3  chromium, firefox, webkit  script-src-elem refused http://localhost:3002/pay.js

refused by the policy, also where the scripts pass
  img-src http://localhost:3003/decor.png  on /silent  chromium, firefox, webkit  seen by silent.spec.ts:3

pages the scripts visited: 7  (coverage.txt)
the policy is weak
  high  script-src  'unsafe-inline' allows the execution of unsafe in-page scripts and event handlers.
  medium  script-src  Allow only resources downloaded over HTTPS.
  medium  style-src  Allow only resources downloaded over HTTPS.
  medium  img-src  Allow only resources downloaded over HTTPS.
  medium  font-src  Allow only resources downloaded over HTTPS.

not covered
  pages that no script visits are not known: give --pages with the pages of the site
  service workers are blocked, so none was tested
  workers and pages of other sites carry their own policy and were not changed

does not hold: 1 script fail and 2 things refused
report in cspprove-report
```

Everything the policy refuses is listed, also the picture that no script looks at. The last line says `holds for 7 scripts and 7 pages in chromium, firefox, webkit` only when nothing is refused, nothing failed and nothing is left unproven, and it says for how many. A script that fails without the policy, a script that is skipped, a browser that is not installed, a page of your list that no script visits: each is named under `not proven`, and the exit code is 3.

### Taking out what is not needed

```sh
cspprove shrink --site http://127.0.0.1:3000 --policy policy.txt --scripts e2e/ --config shrink.config.ts --browsers chromium
```

```
chromium  without policy 3 of 3 pass   with policy 3 of 3 pass

shrink
4 of 13 sources are never needed: script-src 'unsafe-inline', script-src http://localhost:3003, style-src http://localhost:3001, img-src http://localhost:3003
needed: script-src 'self', script-src http://localhost:3001, script-src http://localhost:3002, style-src 'self', style-src 'unsafe-inline', img-src 'self', img-src data:, img-src http://localhost:3001, font-src http://localhost:3001
tries: 25, and a source was only left out after 3 runs that passed in every browser
smallest policy under which the scripts pass:
default-src 'none'; script-src 'self' http://localhost:3001 http://localhost:3002; style-src 'self' 'unsafe-inline'; img-src 'self' data: http://localhost:3001; font-src http://localhost:3001
the policy has gaps
  medium  script-src  Allow only resources downloaded over HTTPS.
  medium  img-src  Allow only resources downloaded over HTTPS.
  medium  font-src  Allow only resources downloaded over HTTPS.

holds for 3 scripts and 3 pages in chromium
```

The scripts of that run were three of the seven in the example above, chosen by the config. The first policy had `'unsafe-inline'` for scripts: no script needs it, so it is gone, and the smallest policy is no longer called weak.

It begins with the same run and goes on only when the verdict is `holds`: every script passes under the policy, nothing is refused and nothing is unproven. Otherwise it prints that run and exits 1 or 3. Then it takes sources out of the policy in groups, runs the scripts under what is left, and splits a group that makes anything fail or refuse. A group is only left out when every run of it passes in every browser, with no script skipped or run another way, and each run is repeated three times first (`--repeat`), because a page may need a source on one load in three. A source counts as needed when it was tried alone. A directive that loses its last source says `'none'`. The words `'none'`, `'strict-dynamic'` and `'report-sample'`, `sandbox`, `report-uri`, `report-to` and the trusted types directives are never taken out. A nonce or hash next to `'unsafe-inline'` stays until `'unsafe-inline'` is gone, because taking it out first would switch inline code on.

The smallest policy goes to `policy.min.txt` in the report folder. "Never needed" is only said for what the scripts visit: a source that only a page without a script needs is taken out too, so give `--pages` and read `coverage.txt`.

### Only the text

```sh
cspprove check --policy policy.txt
```

reads the policy with the evaluator of Google and the rules of this program, and says that it used no browser and visited no site. `--strict` makes a policy that is certainly weak exit 1.

## What it does to your scripts

- It runs `playwright test` of your project, in each browser alone, with one worker and no retries. A config (`--config`) keeps its `use`, timeouts, setup files and `testMatch`. Its projects and web server are not used: each browser is one project.
- A hook is loaded into the process of the scripts and wraps `launch`, `newContext`, `newPage` and `launchPersistentContext`. Every context gets a proxy: a small forwarding server of cspprove on 127.0.0.1, with a password of its own for each run. The browser keeps the address of your site, so cookies, redirects and sign-in at another origin work as they do without it.
- Every answer of the site gets your policy there, in place of the policy of the site, whoever asked for it: a page, a frame, `object` and `embed`, a worker, a worker of a worker, a page that is loaded ahead. Everything for other origins goes through as it is.
- For a site on https the server makes a certificate for the run, which is kept in memory. Chromium is told to trust that one key. Firefox and WebKit get `ignoreHTTPSErrors`, which also lets them accept a bad certificate of another origin during the run. The certificate of your site is checked by the server, unless your context asks for `ignoreHTTPSErrors`.
- Every answer of the site that a page got has to show that it came through with the policy on it. One that does not is named, and the run is not proven: a page that a script answers itself with `route.fulfill`, a browser that went around the proxy.
- `bypassCSP` is switched off in every context, whatever the script or the config says, and the files that mention it are named. Service workers are blocked.
- Chromium gets `--disable-features=LocalNetworkAccessChecks`, because behind a proxy it may refuse the requests of a page to a site on this machine.
- The run with the policy begins in each browser with a canary page that has a policy of its own, and the browser must refuse its inline script. A browser that does not is not proven.
- The policy of the site, enforced or report only, and a policy in a `<meta>` element, are taken out in both runs, and the pages where there was one are named. Whatever the policy of the site keeps out today runs in both runs. If the new policy refuses it, it is listed as refused by the new policy. A script that checks the header of the site itself fails without the policy, and is named as such.
- The policy that the browser gets has `report-uri` to a path of your site that the forwarding server answers itself, so a report never reaches the site. What arrives there is counted next to what the pages tell, so that a refusal in a frame that a script writes, in a page that is rewritten, in a page that stops the events, in a frame that may not be framed (`frame-ancestors`) and in a worker (Chromium and Firefox) is found. A browser whose canary report does not arrive is not proven.
- What stays not proven:
  - a worker in WebKit, of any kind: the policy is on it, but WebKit does not report what a worker refuses;
  - an https site on a loopback address in WebKit on macOS, which goes around the proxy. A test site under a name does not have this;
  - a browser started with `connect` or `connectOverCDP`, a context with a proxy of its own or with client certificates;
  - `sandbox` in the policy;
  - a page that is too large (16 MiB) or packed in an unknown way to take a meta policy out of;
  - whatever else the run names under `not proven`.
- Ctrl-C and `kill` stop the browsers and remove the files of the run. After `kill -9` the temporary folder and the browser profiles stay, and the browsers go on until the scripts end.
- The policy is tested as a header. `report-uri` and `report-to` are left out, so nothing goes to your collector.

### Which script saw a refusal

The name of the script after a refusal is a guess. A refusal that the page tells carries the time of the page, a refusal that only the browser reports carries the time at which the report arrived, and both are put down to the script that was running then. A late report can be put down to the next script. For `shrink` it makes no difference: any refusal counts.

### Nonces

A nonce is new at each load. A policy file holds one text, so it cannot name it. When the policy has a nonce and the pages carry another one, the run ends with exit 4, `cannot be proven`, and says so. A policy with a nonce that the pages carry unchanged can be run, and `check` calls it weak.

### The site

One origin, without a path, a query or a user. The scripts may place orders, so a site that is not on this machine is refused: the address it resolves to is looked at, and only loopback is local. A test site is named with `--allow-host staging.example.com`. `--production` says that the site is neither, and is its own answer. Everything else a page loads goes where a browser would send it.

### Options

| Option | |
|---|---|
| `--site <origin>` | The site |
| `--policy <file>` | The policy: the value of one header, at most 64 KiB, one policy |
| `--scripts <path>` | A folder of Playwright scripts, or one script |
| `--config <file>` | The Playwright config of the scripts |
| `--browsers <list>` | `chromium,firefox,webkit`, one at a time. All three by default |
| `--pages <file>` | Pages of the site, one a line, that scripts should visit |
| `--out <folder>` | Where the report goes: `cspprove-report`. Folder and files are for the owner only |
| `--repeat <n>` | Runs before a source is left out, for `shrink`: 3 |
| `--timeout <seconds>` | Longest time of one run in one browser: 600 |
| `--allow-host <name>` | A test site that is not on this machine |
| `--production` | The site is not on this machine and not a test site |
| `--strict` | Exit 1 when the policy is certainly weak |
| `--json` | One JSON document on stdout |
| `--quiet`, `--verbose` | Only what failed, was refused or is not proven, and the verdict. Or progress and every note |

`cspprove --help` lists them with the exit codes.

### Exit codes

| Code | Means |
|---|---|
| 0 | Holds, for the scripts and pages that are named |
| 1 | A script fails under the policy, or the policy refuses something, or `--strict` and a weak policy |
| 2 | Wrong usage, a policy that is not one policy, a site that is refused |
| 3 | Not proven, or it could not finish: a script that does not pass without the policy, a skipped script, two scripts with one name, a browser that did not run, a page that carries no policy, something the hook cannot see, a page of your list that no script visits, no page loaded, a run that took longer than `--timeout` |
| 4 | Cannot be proven: the policy names a nonce, and the pages carry a new one at each load. A policy file cannot say that, so no run shows that it holds |

### Report

The report folder holds `report.json`, `coverage.txt` and, after `shrink`, `policy.min.txt`. `--json` prints the same document as `report.json` on stdout. Its fields are `version`, `tool`, `toolVersion`, `command`, `outcome`, `exit`, `site`, `policy`, `engines`, `failures`, `refused`, `cannotProve`, `notProven`, `notCovered`, `pages`, `siteCspRemoved`, `metaPolicy`, `staticNonce`, `notes`, `holdsFor` and `shrink`. Fields are added and never renamed within a major version. Addresses in it lose their user, query and fragment, long mixed path segments become `:id`, and cookies and tokens in messages of the scripts are hidden. Messages of Playwright are only shown when a run could not finish, and are cut and cleaned first.

## Development

```sh
make check
```

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE)
