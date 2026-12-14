# @au-bank/saathi-widget

Embeddable AU Saathi assistant. One dependency-free script (about 11 KB gzipped), rendered in a shadow root.

## Script tag

```html
<script src="https://YOUR-SAATHI-HOST/widget/v1/saathi.js" data-lang="auto" data-position="bottom-right" defer></script>
```

| Attribute | Values | Default |
|---|---|---|
| `data-lang` | `auto`, `en`, `hi`, `hinglish` | `auto` |
| `data-position` | `bottom-right`, `bottom-left` | server setting |
| `data-primary`, `data-accent` | `#rrggbb` | server setting |
| `data-launcher` | `hidden` | shown |
| `data-open` | `true` | closed |
| `data-api` | service origin | the script's origin |

A search box anywhere on the page: `<div data-au-saathi-search></div>`.

## npm

```js
import { loadSaathi } from '@au-bank/saathi-widget';
const saathi = await loadSaathi({ api: 'https://YOUR-SAATHI-HOST', lang: 'auto' });
saathi.on('answer', (e) => console.log(e));   // open | close | ask | answer | feedback | error
saathi.ask('FD rates for senior citizens');
```

`window.AUSaathi` exposes the same `open()`, `close()`, `ask(question)` and `on(event, handler)`.

Name, colours, languages, suggested questions, guided topics, voice and the kill switch are set in the admin console and versioned there. The host page needs the service origin in its CSP `script-src` and `connect-src`, and the service needs the host page's origin in `ALLOWED_ORIGINS`.

The package is not published to a registry; `npm pack` in this folder produces the tarball.
