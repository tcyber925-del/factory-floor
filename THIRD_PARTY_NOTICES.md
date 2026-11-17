# Third-party notices

This project is a local-first reconstruction of Warp Factories. It is not affiliated with Warp
and does not copy Warp assets, fonts, icons, prompts, or copy. All labels, prompt text, and
instruction text are original to this project.

## Definition fixtures

The factory definition trees under `fixtures/definitions/` adapt the directory layout of the
public [`warpdotdev/warp-factory-examples`](https://github.com/warpdotdev/warp-factory-examples)
repository, which is distributed under the MIT License.

All prompt and instruction text in `fixtures/definitions/` is original to this project and is not
copied from Warp or from the upstream example repository. See `fixtures/definitions/NOTICE.md`.

## Vendored schemas

The `v1alpha1` factory file schemas under `schemas/warp/v1alpha1/` are vendored from
`https://app.warp.dev/api/v1/factory-files/schemas/v1alpha1/`. They are used only for local
validation of Factory definition files. This project does not claim ownership of them. See
`schemas/warp/v1alpha1/NOTICE.md`.

## UI dependencies

- Icons: [Lucide](https://lucide.dev/) (`lucide-react`), ISC License.
- Markdown rendering: [`react-markdown`](https://github.com/remarkjs/react-markdown), MIT License.
- Code editor: [`@uiw/react-codemirror`](https://github.com/uiwjs/react-codemirror) with
  [`@codemirror/lang-markdown`](https://github.com/codemirror/lang-markdown) and
  [`@codemirror/lang-yaml`](https://github.com/codemirror/lang-yaml), MIT License.

Fonts fall back to the system font stack; no bundled font files are used.
