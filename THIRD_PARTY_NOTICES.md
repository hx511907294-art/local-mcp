# Third-Party Notices

**LocalMCP** is licensed under the **Apache License, Version 2.0** (see `LICENSE`
and `NOTICE` in the repository root). This file is distributed together with
desktop installers and the `localmcp-cli` npm package, and serves as the single
source of truth for third-party copyright notices and license texts covering
source adaptations, bundled native binaries, Go sidecars, runtime dependencies,
mobile packages, and bundled fonts.

For a categorized Chinese quick-reference inventory, see
`docs/THIRD_PARTY_NOTICES.md`. For third-party AI engine brand icon provenance,
see `docs/ENGINE_ICON_SOURCES.md`.

---

## 1. Source Code Adaptations & Upstream Inspirations

### Orca (`github.com/stablyai/orca`)

Portions of the Bot system — including the 24 built-in Bot templates catalog,
Bot home folder layout conventions (`SOUL.md`, `MEMORY.md`, `AGENTS.md`,
`CLAUDE.md`, `memory/`), first-run guidance flow, sidebar folder/search model,
cross-app Bot import source discovery and plan schema, and per-session Bot-to-CLI
MCP/instructions injection (`src/bots/cli-inject.js`) — were adapted from
Orca (commit `a3c5d0e`).

MIT License

Copyright (c) 2026 Lovecast Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

---

### DroidPod (`github.com/HyunSeob/droidpod`)

Portions of the Android phone-control core under
`android/app/src/main/java/net/localmcp/mobile/phone/` and
`android/app/src/main/res/xml/accessibility_service_config.xml` — including the
accessibility screen tree, selector engine, screenshot geometry/encoding,
notification listener with RemoteInput reply, Sensitive App Guard matcher,
pause epoch guard, and structured `sent`/`not_sent`/`unknown` RPC dispatcher —
were selectively ported from DroidPod (commit `d96b593`). See
`android/UPSTREAM.md` for the exact file mapping.

MIT License

Copyright (c) 2026 HyunSeob

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

---

### LocalMCP Go (`github.com/x500x/local-mcp-go`)

Android DNS discovery/DoH fallback (`tools/mobile-node/android_dns.go`,
`tools/tsfunnel/android_dns_linux.go` / `android_dns_android.go`), Cloudflare
Quick Tunnel `--edge` bypass (`tools/mobile-node/tunnel_cf.go`), Android 10+
W^X `jniLibs` `useLegacyPackaging` bundling convention, Android 14/15
`SPECIAL_USE` foreground service keep-alive patterns, and CLI stdio guard
inspiration (`src/cli/stdio.js`, `src/cli/stdio-guard.js`,
`src/cli/stdio-entry.js`, see issue #32) were adapted from or inspired by
`x500x/local-mcp-go`.

Apache License 2.0

Copyright (c) 2026 x500x and contributors

Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at http://www.apache.org/licenses/LICENSE-2.0.
The full text of the Apache License, Version 2.0 is included in `LICENSE`.

---

### DeepSeek Harness / DSH (`github.com/deepseek-ai/deepseek-harness`)

Mobile `VisualViewport` and outer-scroll guard logic (`bindMobileViewportEngine`)
in `src/ui/public/app.js` was ported from DSH `viewport.ts`.

MIT License (see Section 8 for the standard MIT License text).

---

### Paseo (`github.com/getpaseo/paseo`)

ACP agent registry catalog references (extended in this repository to 50+
standard ACP CLIs and 67+ engines), persistent bidirectional RPC/SSE interaction
models for Codex/OpenCode/Pi, and `/handoff`, `/advisor`, `/committee` workflow
preset conventions were referenced without bundling upstream source or binaries.

Apache License 2.0 (full text included in `LICENSE`).

---

## 2. Bundled Native Binaries & Go Sidecars

Desktop installers bundle native binaries under `resources/bin/` (plus the
Electron runtime). Android builds bundle Go sidecars under `jniLibs`
(`arm64-v8a`). The `localmcp-cli` npm package does not include native binaries.

| Component | Version | License | Upstream / Copyright |
| :--- | :--- | :--- | :--- |
| **Electron** | `45.6.0` | `MIT` | `electron/electron` (see bundled `LICENSES.chromium.html` in desktop builds) |
| **Cua Driver (`cua-driver-rs`)** | `0.81.1` | `MIT` | `trycua/cua` (telemetry disabled via `CUA_TELEMETRY_ENABLED=0`; no AGPL plugins) |
| **Everything (`voidtools`)** | `1.4.1.1032` | `MIT` | `voidtools.com` (`Copyright (c) 2026 voidtools`) |
| **Perl-Compatible Regular Expressions (PCRE)** | bundled in Everything | `BSD-3-Clause` | `Copyright (c) 1997-2012 University of Cambridge` |
| **cloudflared** | `2026.11.2` | `Apache-2.0` | `cloudflare/cloudflared` |
| **frpc (`frp`)** | `0.72.0` | `Apache-2.0` | `fatedier/frp` |
| **Tailscale / `tsnet` (`localmcp-tsfunnel`)** | `tailscale.com v1.106.4` | `BSD-3-Clause` | `tailscale/tailscale` (`Copyright (c) Tailscale Inc. & AUTHORS`) |
| **Go Sidecar Dependencies (`tools/tsfunnel/go.mod`)** | `go 1.27.5` | `BSD-3-Clause` / `Apache-2.0` / `MIT` | Includes `gvisor.dev/gvisor` (`Apache-2.0`), `github.com/tailscale/wireguard-go` (`MIT`), `golang.org/x/crypto v0.59.0` and `golang.org/x/*` (`BSD-3-Clause`), and indirect modules listed in `tools/tsfunnel/go.mod` / `go.sum` |
| **Android `mobile-node` Go Sidecar (`tools/mobile-node/go.mod`)** | `go 1.26.0` | `BSD-3-Clause` | Direct dependency `golang.org/x/crypto v0.59.0` (indirect: `golang.org/x/sys v0.50.0`) |

---

## 3. Core Runtime Dependencies (`package.json` `dependencies`)

`src/` and `localmcp-cli` ship with exactly 9 pure JS/WASM runtime dependencies:

| Package | Locked Version | License | Upstream |
| :--- | :--- | :--- | :--- |
| **`@jsquash/jpeg`** | `1.6.0` | `Apache-2.0` | `jamsinclair/jSquash` |
| **`@jsquash/png`** | `3.1.1` | `Apache-2.0` | `jamsinclair/jSquash` |
| **`@jsquash/resize`** | `2.1.1` | `Apache-2.0` | `jamsinclair/jSquash` |
| **`@jsquash/webp`** | `1.5.0` | `Apache-2.0` | `jamsinclair/jSquash` |
| **`@modelcontextprotocol/sdk`** | `1.32.3` | `MIT` | `modelcontextprotocol/typescript-sdk` |
| **`ajv`** | `8.20.0` | `MIT` | `ajv-validator/ajv` |
| **`dotenv`** | `16.6.1` | `BSD-2-Clause` | `motdotla/dotenv` |
| **`uuid`** | `14.0.3` | `MIT` | `uuidjs/uuid` |
| **`zod`** | `4.6.7` | `MIT` | `colinhacks/zod` |

---

## 4. Bundled Fonts & Frontend Runtime Assets

These assets are compiled into or bundled directly inside `src/ui/public/`,
`desktop/renderer-dist/`, and `mobile/assets/`:

| Component | Version | License | Attribution / Location |
| :--- | :--- | :--- | :--- |
| **Chakra Petch Font** | `500` / `600` / `700` | `OFL-1.1` | `Copyright 2018 The Chakra Petch Project Authors` (designed by Cadson Demak). Bundled in `desktop/renderer-src/assets/fonts/`, `src/ui/public/fonts/`, and `mobile/assets/fonts/` |
| **Lucide Icons (`lucide-react`)** | `1.86.0` | `ISC` | `lucide-icons/lucide` (`Copyright (c) for portions of Lucide are held by Cole Bemis 2013-2022 as part of Feather (MIT). All other copyright (c) for Lucide are held by Lucide Contributors 2022.`) |
| **Lucide Icons Flutter (`lucide_icons_flutter`)** | `3.1.25` | `MIT` | `Copyright (c) 2024 vqhapp` (underlying Lucide icon set licensed under `ISC`) |
| **`open-bot-avatar`** | `0.5.2` | `MIT` | Compiled into `src/ui/public/bot-avatar-runtime.js` and `src/ui/public/bot-avatar-gallery.js` |
| **`mdast-util-from-markdown` / `mdast-util-gfm` / `micromark-*`** | `2.1.0` / `3.1.0` / `2.x-3.x` | `MIT` | Compiled into `src/ui/public/markdown-parser.js` |
| **`react` / `react-dom` / `radix-ui` / `clsx` / `tailwind-merge` / `tw-animate-css`** | `19.3.1` / `1.8.1` / `2.1.1` / `3.7.3` / `1.4.0` | `MIT` | Bundled into `desktop/renderer-dist/` |
| **`class-variance-authority`** | `0.7.1` | `Apache-2.0` | Bundled into `desktop/renderer-dist/` |

---

## 5. Desktop Build & Tooling Dependencies (`devDependencies`)

Used during static asset compilation, packaging, and automated testing (not
shipped directly as standalone runtime libraries unless listed in Section 4):

| Package | Locked Version | License | Purpose |
| :--- | :--- | :--- | :--- |
| **`tailwindcss` / `@tailwindcss/vite`** | `4.3.5` | `MIT` | CSS utility build toolchain |
| **`vite` / `@vitejs/plugin-react`** | `8.4.1` / `6.3.1` | `MIT` | Desktop & web static bundler |
| **`electron-builder`** | `26.18.1` | `MIT` | Windows WiX MSI / portable ZIP, macOS DMG, and Linux AppImage / deb packaging |
| **`rcedit`** | `5.0.2` | `MIT` | Windows executable icon and version resource editor |
| **`playwright`** | `1.66.1` | `Apache-2.0` | Automated UI verification and demo capture (test/dev only) |

---

## 6. Android & Flutter Mobile Dependencies

### Android Shell (`android/app/build.gradle.kts`)

| Dependency | Version | License | Scope |
| :--- | :--- | :--- | :--- |
| **`com.google.zxing:core`** | `3.5.3` | `Apache-2.0` | Implementation (QR scanning/decoding) |
| **`androidx.core:core-ktx`** | `1.13.1` | `Apache-2.0` | Implementation |
| **`androidx.activity:activity-ktx`** | `1.9.3` | `Apache-2.0` | Implementation |
| **`androidx.webkit:webkit`** | `1.12.1` | `Apache-2.0` | Implementation |
| **`junit:junit`** | `4.13.2` | `EPL-1.0` | Test only |
| **`org.json:json`** | `20240303` | `JSON License` | Test only |

### Flutter Mobile Client (`mobile/pubspec.yaml` / `mobile/pubspec.lock`)

| Package | Locked Version | License | Scope |
| :--- | :--- | :--- | :--- |
| **Flutter SDK (`flutter`, `flutter_localizations`)** | SDK (`Dart ^3.14.4`) | `BSD-3-Clause` | Runtime |
| **`material_ui`** | `1.14.0` | `BSD-3-Clause` | Runtime |
| **`cupertino_ui`** | `1.1.8` | `BSD-3-Clause` | Runtime |
| **`http`** | `1.7.0` | `BSD-3-Clause` | Runtime |
| **`web_socket_channel`** | `3.0.3` | `BSD-3-Clause` | Runtime |
| **`shared_preferences`** | `2.5.6` | `BSD-3-Clause` | Runtime |
| **`path_provider`** | `2.1.7` | `BSD-3-Clause` | Runtime |
| **`markdown`** | `7.4.0` | `BSD-3-Clause` | Runtime |
| **`webview_flutter`** | `4.14.1` | `BSD-3-Clause` | Runtime |
| **`cupertino_icons`** | `1.0.9` | `MIT` | Runtime |
| **`file_picker`** | `10.3.10` | `MIT` | Runtime |
| **`lucide_icons_flutter`** | `3.1.25` | `MIT` | Runtime (`Copyright (c) 2024 vqhapp`) |
| **`flutter_lints`** | `6.0.0` | `BSD-3-Clause` | Dev only |

---

## 7. Third-Party Brand Icons & Trademarks

Offline icons used in `src/ui/public/engine-icons.js` and `mobile/assets/engines/`
identify discovered third-party AI engines and ACP registry entries. Their source
audit is documented in `docs/ENGINE_ICON_SOURCES.md`. All product names, logos,
and trademarks remain the property of their respective owners.

---

## 8. Standard License Texts

### Apache License, Version 2.0

The full text of the Apache License, Version 2.0 is provided in `LICENSE` at the
root of this repository and distributed with every package.

### MIT License (Standard Text)

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

### BSD 3-Clause License (Tailscale, PCRE, Go `x/*`, Flutter Packages)

Redistribution and use in source and binary forms, with or without modification,
are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this
   list of conditions and the following disclaimer.
2. Redistributions in binary form must reproduce the above copyright notice,
   this list of conditions and the following disclaimer in the documentation
   and/or other materials provided with the distribution.
3. Neither the name of the copyright holder nor the names of its contributors
   may be used to endorse or promote products derived from this software without
   specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND
ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR
ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES
(INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES;
LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON
ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS
SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

### BSD 2-Clause License (`dotenv`)

Redistribution and use in source and binary forms, with or without modification,
are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this
   list of conditions and the following disclaimer.
2. Redistributions in binary form must reproduce the above copyright notice,
   this list of conditions and the following disclaimer in the documentation
   and/or other materials provided with the distribution.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND
ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR
ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES
(INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES;
LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON
ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS
SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

### ISC License (`lucide-react` / Lucide)

Permission to use, copy, modify, and/or distribute this software for any purpose
with or without fee is hereby granted, provided that the above copyright notice
and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH
REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND
FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS
OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER
TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF
THIS SOFTWARE.

### SIL Open Font License, Version 1.1 (`Chakra Petch`)

Copyright 2018 The Chakra Petch Project Authors (designed by Cadson Demak).

This Font Software is licensed under the SIL Open Font License, Version 1.1.
This license is copied below, and is also available with a FAQ at:
https://scripts.sil.org/OFL

-----------------------------------------------------------
SIL OPEN FONT LICENSE Version 1.1 - 26 February 2007
-----------------------------------------------------------

PREAMBLE
The goals of the Open Font License (OFL) are to stimulate worldwide
development of collaborative font projects, to support the font creation
efforts of academic and linguistic communities, and to provide a free and
open framework in which fonts may be shared and improved in partnership
with others.

The OFL allows the licensed fonts to be used, studied, modified and
redistributed freely as long as they are not sold by themselves. The
fonts, including any derivative works, can be bundled, embedded,
redistributed and/or sold with any software provided that any reserved
names are not used by derivative works. The fonts and derivatives,
however, cannot be released under any other type of license. The
requirement for fonts to remain under this license does not apply
to any document created using the fonts or their derivatives.

DEFINITIONS
"Font Software" refers to the set of files released by the Copyright
Holder(s) under this license and clearly marked as such. This may
include source files, build scripts and documentation.

"Reserved Font Name" refers to any names specified as such after the
copyright statement(s).

"Original Version" refers to the collection of Font Software components as
distributed by the Copyright Holder(s).

"Modified Version" refers to any derivative made by adding to, deleting,
or substituting -- in part or in whole -- any of the components of the
Original Version, by changing formats or by porting the Font Software to a
new environment.

"Author" refers to any designer, engineer, programmer, technical
writer or other person who contributed to the Font Software.

PERMISSION & CONDITIONS
Permission is hereby granted, free of charge, to any person obtaining
a copy of the Font Software, to use, study, copy, merge, embed, modify,
redistribute, and sell modified and unmodified copies of the Font
Software, subject to the following conditions:

1) Neither the Font Software nor any of its individual components,
in Original or Modified Versions, may be sold by itself.

2) Original or Modified Versions of the Font Software may be bundled,
redistributed and/or sold with any software, provided that each copy
contains the above copyright notice and this license. These can be
included either as standalone text files, as header texts or in the
appropriate machine-readable metadata fields in text or binary files as
long as those fields can be easily viewed by the user.

3) No Modified Version of the Font Software may use the Reserved Font
Name(s) unless explicit written permission is granted by the corresponding
Copyright Holder. This restriction only applies to the primary font name
as presented to the users.

4) The name(s) of the Copyright Holder(s) or the Author(s) of the Font
Software shall not be used to promote, endorse or advertise any
Modified Version, except as required to acknowledge the contribution of
the Copyright Holder(s) and the Author(s) or with explicit written
permission.

5) The Font Software, modified or unmodified, in part or in whole,
must be distributed entirely under this license, and must not be
distributed under any other license. The requirement for fonts to
remain under this license does not apply to any document created
using the Font Software.

TERMINATION
This license becomes null and void if any of the above conditions are not met.

DISCLAIMER
THE FONT SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT
OF COPYRIGHT, PATENT, TRADEMARK, OR OTHER RIGHT. IN NO EVENT SHALL THE
COPYRIGHT HOLDER BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY,
INCLUDING ANY GENERAL, SPECIAL, INDIRECT, INCIDENTAL, OR CONSEQUENTIAL
DAMAGES, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
FROM, OUT OF OR IN CONNECTION WITH THE USE OR INABILITY TO USE THE FONT
SOFTWARE OR FROM OTHER DEALINGS IN THE FONT SOFTWARE.
