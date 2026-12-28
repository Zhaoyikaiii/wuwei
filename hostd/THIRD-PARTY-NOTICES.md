# Third-Party Notices for `wuwei-hostd`

`wuwei-hostd` is licensed under the MIT License (see `../LICENSE`).

The event outbox uses [SQLite](https://sqlite.org/copyright.html) (public domain)
through [rusqlite and libsqlite3-sys](https://github.com/rusqlite/rusqlite).

Copyright (c) 2014 The rusqlite developers

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.

When built with the `embedded-herdr` feature (enabled by default), `wuwei-hostd` embeds and statically links:

- **herdr-core** (`https://github.com/herdrdev/herdr-core`, tag `v0.1.23`)
  - License: **Apache License 2.0** (`https://www.apache.org/licenses/LICENSE-2.0`)
  - Upstream copyright and third-party dependency notices (including `libghostty-vt` / Ghostty) are preserved from the upstream `herdr-core` repository and accessible via `wuwei-hostd hc --licenses`.
  - No modifications were made to upstream `herdr-core` source files; `wuwei-hostd` consumes it as a Cargo dependency.
