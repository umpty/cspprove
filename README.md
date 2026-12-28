<img src=".github/logo.svg" width="72" height="72" alt="">

# cspprove

Proves that a site still works under a content security policy, and which parts of the policy it can do without, by running your own Playwright scripts.

Not released yet.

## Install and update

```sh
npm install --global --allow-remote=root https://github.com/umpty/cspprove/releases/latest/download/cspprove.tgz
```

Run the same command again to update. As a library, with the version you want:

```sh
npm install https://github.com/umpty/cspprove/releases/download/v<version>/cspprove-<version>.tgz
```

The newest version is on the [release page](https://github.com/umpty/cspprove/releases/latest). From npm 12 on, the project that uses it needs `allow-remote=root` in its `.npmrc`.

## Usage

```ts
import { greet } from 'cspprove';

greet('world');
```

## Development

```sh
make check
```

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE)
