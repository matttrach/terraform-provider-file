# Changelog

## Unreleased

### Bug Fixes

- **env**: fix PS1 prompt line-wrapping and remove terminal columns resizing to prevent glitches

## [2.4.2](https://github.com/matttrach/terraform-provider-file/compare/v2.4.17...v2.4.2) (2026-12-19)


### Features

* add data sources and organize code ([#148](https://github.com/matttrach/terraform-provider-file/issues/148)) ([b0b84c1](https://github.com/matttrach/terraform-provider-file/commit/b0b84c140972cc32303c2ce588a16f3cf867525d))
* add snapshot compression and decompression ([#159](https://github.com/matttrach/terraform-provider-file/issues/159)) ([fc79fb6](https://github.com/matttrach/terraform-provider-file/commit/fc79fb629148d5d3333ec053e0f80173d8c6146d))
* add snapshots ([#153](https://github.com/matttrach/terraform-provider-file/issues/153)) ([42322ba](https://github.com/matttrach/terraform-provider-file/commit/42322babc8324adf304c9466f6b1ba39517ca588))
* fix immutable release ([#268](https://github.com/matttrach/terraform-provider-file/issues/268)) ([714b4b4](https://github.com/matttrach/terraform-provider-file/commit/714b4b425a33d8f6d238dec9e0262277ef97ef13))
* make file and snapshot contents sensitive ([#163](https://github.com/matttrach/terraform-provider-file/issues/163)) ([f9beb35](https://github.com/matttrach/terraform-provider-file/commit/f9beb35bca9dbd2dbf04098f64a7a18e84b1f627))
* Trust Pyramid verification, local review and platform dirs ([#472](https://github.com/matttrach/terraform-provider-file/issues/472)) ([efce445](https://github.com/matttrach/terraform-provider-file/commit/efce445fb26a653f21fb48c55a07df43ab042d14))
* update flake ([#183](https://github.com/matttrach/terraform-provider-file/issues/183)) ([d7c83ba](https://github.com/matttrach/terraform-provider-file/commit/d7c83ba1ea391a722e56f788cdd5e600c2b260bd))


### Bug Fixes

* abstract OS file functions ([#6](https://github.com/matttrach/terraform-provider-file/issues/6)) ([3ad0663](https://github.com/matttrach/terraform-provider-file/commit/3ad0663037a4d1892a576f7181d5c9a8daaa36d8))
* add a new goreleaser config for manual releases ([#368](https://github.com/matttrach/terraform-provider-file/issues/368)) ([1d18a97](https://github.com/matttrach/terraform-provider-file/commit/1d18a976dd313703cb52e5ea90b2ce753ea529ff))
* add a new testing harness to validate OS and kernel issues ([#328](https://github.com/matttrach/terraform-provider-file/issues/328)) ([03109e7](https://github.com/matttrach/terraform-provider-file/commit/03109e7b365c5d2e0dce7e49dd5a1bd1397d92d2))
* add a new workflow for release candidates ([#93](https://github.com/matttrach/terraform-provider-file/issues/93)) ([f50cbce](https://github.com/matttrach/terraform-provider-file/commit/f50cbceeeeeb177fc4504bb5a639a042e5b09258))
* add agentic framework, update nix flake, and remove workflows ([#322](https://github.com/matttrach/terraform-provider-file/issues/322)) ([0698106](https://github.com/matttrach/terraform-provider-file/commit/0698106aa2ae08dfa3f476a8759210f862d6ed28))
* add auth fallback and modernize shell conditionals ([#440](https://github.com/matttrach/terraform-provider-file/issues/440)) ([47d81d0](https://github.com/matttrach/terraform-provider-file/commit/47d81d047d168775c92371016be031b36445639b))
* add automation to generate sub issues ([#7](https://github.com/matttrach/terraform-provider-file/issues/7)) ([5f092ac](https://github.com/matttrach/terraform-provider-file/commit/5f092ac3528b11da66e52ebaa05783f7d4967544))
* add aws credentials for full tests ([#361](https://github.com/matttrach/terraform-provider-file/issues/361)) ([b45fb5f](https://github.com/matttrach/terraform-provider-file/commit/b45fb5fc31424323ed9d61d4fb38ea545475a75b))
* add back port pr ([#27](https://github.com/matttrach/terraform-provider-file/issues/27)) ([f11e0f2](https://github.com/matttrach/terraform-provider-file/commit/f11e0f2d0f56e583315447695c15c4159893a134))
* add checkout action before release please ([#101](https://github.com/matttrach/terraform-provider-file/issues/101)) ([eb61848](https://github.com/matttrach/terraform-provider-file/commit/eb6184873ccfda7367f605bbe2fbc5b032990e38))
* add checkout before release-please and add force-tag-creation ([#357](https://github.com/matttrach/terraform-provider-file/issues/357)) ([b9915ee](https://github.com/matttrach/terraform-provider-file/commit/b9915ee28e99b003859ae3d91ccceb72b4b6bf51))
* add console line converting object to string ([#42](https://github.com/matttrach/terraform-provider-file/issues/42)) ([91ed4c1](https://github.com/matttrach/terraform-provider-file/commit/91ed4c1e6d92d90b46ead078b1a775ad311ee602))
* add console line to see context ([#13](https://github.com/matttrach/terraform-provider-file/issues/13)) ([b22c62a](https://github.com/matttrach/terraform-provider-file/commit/b22c62a00d0ebb2292a36f3b49b58e71732b86e7))
* add console log to check context ([#38](https://github.com/matttrach/terraform-provider-file/issues/38)) ([f7af5f9](https://github.com/matttrach/terraform-provider-file/commit/f7af5f97cdff11919a361467df7d00e273a866c5))
* add gpg environment variables to nix ([#336](https://github.com/matttrach/terraform-provider-file/issues/336)) ([3e4eb27](https://github.com/matttrach/terraform-provider-file/commit/3e4eb2726aa438218877da5f529547774cfad45d))
* add manual backport workflow ([#128](https://github.com/matttrach/terraform-provider-file/issues/128)) ([c57fe6a](https://github.com/matttrach/terraform-provider-file/commit/c57fe6af0289d48f88984127897ad84327beff61))
* add release secrets from vault ([#2](https://github.com/matttrach/terraform-provider-file/issues/2)) ([e5ffcc1](https://github.com/matttrach/terraform-provider-file/commit/e5ffcc11a56d3b4d38fdbed0ecdb02edc587e7af))
* add retry and backoff logic when publishing releases ([#374](https://github.com/matttrach/terraform-provider-file/issues/374)) ([ff2b1ba](https://github.com/matttrach/terraform-provider-file/commit/ff2b1bafe0c7334454af2ee2d59bceecb2cd15b5))
* add review loop use case and harden git diff against ext-diff ([#443](https://github.com/matttrach/terraform-provider-file/issues/443)) ([32eb830](https://github.com/matttrach/terraform-provider-file/commit/32eb830b89d7b6fdf8f67aaf55315308cc4d9731))
* add scheduled auto-merge and Copilot AI squash-merge ([#377](https://github.com/matttrach/terraform-provider-file/issues/377)) ([1ebde79](https://github.com/matttrach/terraform-provider-file/commit/1ebde79e8666d0932a9d0dc996930988168104ef))
* add team members individually to issue ([#40](https://github.com/matttrach/terraform-provider-file/issues/40)) ([da1738b](https://github.com/matttrach/terraform-provider-file/commit/da1738bbb0598cf3102709f1c24465cb1e9b5bc1))
* add temp nix script to gitignore for release ([#338](https://github.com/matttrach/terraform-provider-file/issues/338)) ([82cd2e9](https://github.com/matttrach/terraform-provider-file/commit/82cd2e96c55d07af6eca62be135d37b3b18a0276))
* add turn budget accounting and modularize agent test suites ([#437](https://github.com/matttrach/terraform-provider-file/issues/437)) ([8068a1b](https://github.com/matttrach/terraform-provider-file/commit/8068a1ba5971a99075c05a1eb4f4202d258eb2bf))
* add write access to the actions permission ([#63](https://github.com/matttrach/terraform-provider-file/issues/63)) ([c4c615a](https://github.com/matttrach/terraform-provider-file/commit/c4c615ade0197f44adaaaac138b06f96e464d206))
* add zod schema validation and retry engine for agent outputs ([#441](https://github.com/matttrach/terraform-provider-file/issues/441)) ([afef08b](https://github.com/matttrach/terraform-provider-file/commit/afef08b6b68df2cf9ea5cddadc809485740b1fd1))
* **agent:** implement three-tier async architecture and multi-gate cryptographic gating ([#423](https://github.com/matttrach/terraform-provider-file/issues/423)) ([4f99980](https://github.com/matttrach/terraform-provider-file/commit/4f9998028a6fc4468898807a8d8fef8836cba328))
* alter release-please config to release from main ([#331](https://github.com/matttrach/terraform-provider-file/issues/331)) ([5e89ad0](https://github.com/matttrach/terraform-provider-file/commit/5e89ad026a4eb0d9aed37e1f6e9a539df89f4e04))
* assign users to main pr ([#25](https://github.com/matttrach/terraform-provider-file/issues/25)) ([ade5add](https://github.com/matttrach/terraform-provider-file/commit/ade5addd2bc38b9694aa1a873cea1db8305d8245))
* backport PR need individual assignees ([#88](https://github.com/matttrach/terraform-provider-file/issues/88)) ([66b964f](https://github.com/matttrach/terraform-provider-file/commit/66b964f45ca543816423bdc41cc0d0bee73ccd58))
* bump action dependencies ([0533008](https://github.com/matttrach/terraform-provider-file/commit/0533008f61d18a96f9107221c4df260280919a70))
* bump dependency from 8 to 27 in tools ([#29](https://github.com/matttrach/terraform-provider-file/issues/29)) ([5e205de](https://github.com/matttrach/terraform-provider-file/commit/5e205dec0c11fe197d6b23c260f34117587f317e))
* bump github.com/ulikunitz/xz from 0.5.10 to 0.5.14 in /test ([#126](https://github.com/matttrach/terraform-provider-file/issues/126)) ([451a101](https://github.com/matttrach/terraform-provider-file/commit/451a101355a87068280b1358e077b660a5d3cac7))
* Change how we detect release please status ([#289](https://github.com/matttrach/terraform-provider-file/issues/289)) ([4061dcd](https://github.com/matttrach/terraform-provider-file/commit/4061dcdefa636a138fd38c6194f11cf7832c8de8))
* clean up framework for portability ([#430](https://github.com/matttrach/terraform-provider-file/issues/430)) ([784e804](https://github.com/matttrach/terraform-provider-file/commit/784e804f6d6cec3becff1b2a4a0dde2476e29456))
* combine GPG import and GoReleaser steps ([#340](https://github.com/matttrach/terraform-provider-file/issues/340)) ([af5f461](https://github.com/matttrach/terraform-provider-file/commit/af5f4610f7a4cfc00568e0a2b9d819596fa64ec1))
* consolidate workflows, remove spinning, add acceptance test to pr ([#330](https://github.com/matttrach/terraform-provider-file/issues/330)) ([60c17f4](https://github.com/matttrach/terraform-provider-file/commit/60c17f436ebca00ebb35904fe871fa3a750eec89))
* correct sub issue address ([#47](https://github.com/matttrach/terraform-provider-file/issues/47)) ([5c22091](https://github.com/matttrach/terraform-provider-file/commit/5c220916e472616dbe55604c06b158428cdb0ede))
* correct the rc calculation ([#121](https://github.com/matttrach/terraform-provider-file/issues/121)) ([e3164d8](https://github.com/matttrach/terraform-provider-file/commit/e3164d8a78a228ef331e9dca8bc93e89c5a189ed))
* create a new array to save labels ([#36](https://github.com/matttrach/terraform-provider-file/issues/36)) ([a9b314e](https://github.com/matttrach/terraform-provider-file/commit/a9b314efd486e03d35dcf32a30f65d07ea1289dd))
* create issue when a pull request hits main ([#20](https://github.com/matttrach/terraform-provider-file/issues/20)) ([241b72e](https://github.com/matttrach/terraform-provider-file/commit/241b72e742810a3eecb26d0a8620c83e79686901))
* Enforce Fail-Closed Security, Cryptographic Signing, and Error Handling Gating ([45b2805](https://github.com/matttrach/terraform-provider-file/commit/45b2805007591d85d8bfb6972c1a975db8b76370))
* Enforce Fail-Closed Security, Cryptographic Signing, and Error Handling Gating ([45b2805](https://github.com/matttrach/terraform-provider-file/commit/45b2805007591d85d8bfb6972c1a975db8b76370))
* extract proper secret id from keyring ([#348](https://github.com/matttrach/terraform-provider-file/issues/348)) ([80140ec](https://github.com/matttrach/terraform-provider-file/commit/80140ecad7e6fdd1b8b5874257de9dc4bd0b2468))
* Feature/toml docs migration ([#429](https://github.com/matttrach/terraform-provider-file/issues/429)) ([6d338f9](https://github.com/matttrach/terraform-provider-file/commit/6d338f960dfe0b90af3ceef8351dab491334e235))
* Fix commit gate ([#427](https://github.com/matttrach/terraform-provider-file/issues/427)) ([25b2164](https://github.com/matttrach/terraform-provider-file/commit/25b2164a5e069eb89ffb7d54a70f300f5f042947))
* fix full release by properly collecting release please output ([#363](https://github.com/matttrach/terraform-provider-file/issues/363)) ([00314b2](https://github.com/matttrach/terraform-provider-file/commit/00314b24816b3668cc2ef37f528dec980e69d634))
* fix noisy hook and stabilize tests ([#442](https://github.com/matttrach/terraform-provider-file/issues/442)) ([63aac63](https://github.com/matttrach/terraform-provider-file/commit/63aac63d2cbb1a86b4fd76f11515f4683539e9bc))
* fix release and release candidate race ([#221](https://github.com/matttrach/terraform-provider-file/issues/221)) ([2c3dbd8](https://github.com/matttrach/terraform-provider-file/commit/2c3dbd87ce6dc72a391fd929adc8387da2b48ad2))
* fix release please config and create local tag for goreleaser ([#350](https://github.com/matttrach/terraform-provider-file/issues/350)) ([a57c6fb](https://github.com/matttrach/terraform-provider-file/commit/a57c6fbe9810d7a7d4adec4523e74d9cadfce79d))
* fix release-please config putting draft in packages ([#356](https://github.com/matttrach/terraform-provider-file/issues/356)) ([8445da7](https://github.com/matttrach/terraform-provider-file/commit/8445da7526999445cd8337d3e633f282669bcf52))
* fix tag verification in tag creation for manual release ([#367](https://github.com/matttrach/terraform-provider-file/issues/367)) ([95c85a9](https://github.com/matttrach/terraform-provider-file/commit/95c85a9d3ec34cbc7de55b41ddb5f155786f4e7a))
* flipped conditional ([#291](https://github.com/matttrach/terraform-provider-file/issues/291)) ([a5caba4](https://github.com/matttrach/terraform-provider-file/commit/a5caba4244a61664cb97e30e19116d224ce480f7))
* **framework:** implement hook error recovery and active gate revocation ([#406](https://github.com/matttrach/terraform-provider-file/issues/406)) ([f89ac23](https://github.com/matttrach/terraform-provider-file/commit/f89ac2388fe9e9039e156887a80a142b177af06d))
* general workflow improvements ([#80](https://github.com/matttrach/terraform-provider-file/issues/80)) ([b8de47c](https://github.com/matttrach/terraform-provider-file/commit/b8de47c589a5ffba34cdb8da0e7841d76a5047a5))
* get version properly ([#109](https://github.com/matttrach/terraform-provider-file/issues/109)) ([5fd4d8d](https://github.com/matttrach/terraform-provider-file/commit/5fd4d8d555ea5a73219e6c91f91242979d5aef73))
* give goreleaser full tag history ([#369](https://github.com/matttrach/terraform-provider-file/issues/369)) ([b9628ff](https://github.com/matttrach/terraform-provider-file/commit/b9628ffcc2f00c0580b85b2fd983651464d9723d))
* give id-token privileges to generate token ([#362](https://github.com/matttrach/terraform-provider-file/issues/362)) ([51327d1](https://github.com/matttrach/terraform-provider-file/commit/51327d17d62976140f6e25e0a89b3689b098fadd))
* give issue write permissions ([#21](https://github.com/matttrach/terraform-provider-file/issues/21)) ([6c10090](https://github.com/matttrach/terraform-provider-file/commit/6c1009008dd1bf0539d2ac6d9340cc608de25054))
* goreleaser tag race condition ([#188](https://github.com/matttrach/terraform-provider-file/issues/188)) ([bd0cb43](https://github.com/matttrach/terraform-provider-file/commit/bd0cb434015ada8152945edba1d70fe9f0cee71f))
* hard code the owner and repo name ([#132](https://github.com/matttrach/terraform-provider-file/issues/132)) ([a92bd56](https://github.com/matttrach/terraform-provider-file/commit/a92bd56465062720741e8b49ea5f5eeb7c7bf78f))
* harden max turns error detection and circular reference handling ([#438](https://github.com/matttrach/terraform-provider-file/issues/438)) ([b062e97](https://github.com/matttrach/terraform-provider-file/commit/b062e974e199a4b2220d33c90e49755d0c3b93c0))
* harden orchestrator security boundaries ([#435](https://github.com/matttrach/terraform-provider-file/issues/435)) ([c92ce48](https://github.com/matttrach/terraform-provider-file/commit/c92ce486f0933c86a85796e1b28eb3672872a12a))
* harden turn recovery and plan schema normalization ([#439](https://github.com/matttrach/terraform-provider-file/issues/439)) ([81d2f97](https://github.com/matttrach/terraform-provider-file/commit/81d2f976146b0b21039926b08c83940f23032755))
* implement enriched, intent-aware tool usage logging ([#444](https://github.com/matttrach/terraform-provider-file/issues/444)) ([2587390](https://github.com/matttrach/terraform-provider-file/commit/25873908810cdce9c2812506aa63986c50cd559b))
* improve agentic framework UX ([#446](https://github.com/matttrach/terraform-provider-file/issues/446)) ([6c620e0](https://github.com/matttrach/terraform-provider-file/commit/6c620e0d2fa9ba0060434ea9156feed8c795b039))
* improve JSON parsing, async logging, and diff hashing ([#436](https://github.com/matttrach/terraform-provider-file/issues/436)) ([be14b85](https://github.com/matttrach/terraform-provider-file/commit/be14b85885178557c86de634f99d2712e5690b1f))
* improve release please configuration ([#84](https://github.com/matttrach/terraform-provider-file/issues/84)) ([368f3fb](https://github.com/matttrach/terraform-provider-file/commit/368f3fbb449be6b932401ea5f2bec94b9911fd0a))
* install nix ([#298](https://github.com/matttrach/terraform-provider-file/issues/298)) ([2232125](https://github.com/matttrach/terraform-provider-file/commit/2232125dff20f716ead2ffd72f1707482124fc3f))
* introduce code-validation skill and integrate with agents ([#451](https://github.com/matttrach/terraform-provider-file/issues/451)) ([7156d20](https://github.com/matttrach/terraform-provider-file/commit/7156d2085009cb574a38b7b81768b6dbf5a90f09))
* introduce quality-assurance script ([#426](https://github.com/matttrach/terraform-provider-file/issues/426)) ([19adc25](https://github.com/matttrach/terraform-provider-file/commit/19adc25fb6a70dc50a8d7af323f0868a8d776e60))
* look for exact tag, grep was finding rc tags ([#371](https://github.com/matttrach/terraform-provider-file/issues/371)) ([796aab0](https://github.com/matttrach/terraform-provider-file/commit/796aab074d45bd0b3f57a717f421bf7c1ee074d9))
* manually generate release candidate tag ([#105](https://github.com/matttrach/terraform-provider-file/issues/105)) ([5d83b0d](https://github.com/matttrach/terraform-provider-file/commit/5d83b0d27a275566b56f4819d174c2a89b574c32))
* move checkout higher in the manual release steps ([#364](https://github.com/matttrach/terraform-provider-file/issues/364)) ([c2f3714](https://github.com/matttrach/terraform-provider-file/commit/c2f37140a88b9eee888e2b522494eb3053322130))
* move docs to their proper locations and fix links ([#424](https://github.com/matttrach/terraform-provider-file/issues/424)) ([4e6e2b4](https://github.com/matttrach/terraform-provider-file/commit/4e6e2b4dd780f0469b8246d448c277e3cd30dd9e))
* move release please to release branches ([#4](https://github.com/matttrach/terraform-provider-file/issues/4)) ([31c5a03](https://github.com/matttrach/terraform-provider-file/commit/31c5a03e8f476f3e73215ff4c732e72d185c68d4))
* only pull credentials after the release ([#68](https://github.com/matttrach/terraform-provider-file/issues/68)) ([7afdc3d](https://github.com/matttrach/terraform-provider-file/commit/7afdc3da8290ab07e3aa444dcd6f0645410b9476))
* overhaul and modernize the Gemini CLI agent skills ([#448](https://github.com/matttrach/terraform-provider-file/issues/448)) ([d831827](https://github.com/matttrach/terraform-provider-file/commit/d831827b0a5f91ad739bf9206c43b566631fb732))
* pass github token to releaser and fix release tests ([#342](https://github.com/matttrach/terraform-provider-file/issues/342)) ([ce54b27](https://github.com/matttrach/terraform-provider-file/commit/ce54b277c534cc86143a51c230d080ea183ad9c2))
* pass version to local tag script ([#352](https://github.com/matttrach/terraform-provider-file/issues/352)) ([29665a7](https://github.com/matttrach/terraform-provider-file/commit/29665a7ac93ae7c2db9660af8df1e23fa2b66a46))
* prevent quality gate bypasses and update system policies ([#425](https://github.com/matttrach/terraform-provider-file/issues/425)) ([fbc964b](https://github.com/matttrach/terraform-provider-file/commit/fbc964b1c384672d019f4d764475a7e7c152a5bb))
* publish manual releases properly ([#281](https://github.com/matttrach/terraform-provider-file/issues/281)) ([e5a8353](https://github.com/matttrach/terraform-provider-file/commit/e5a835382223b78388e70b6e40e1125722e8c07f))
* push tag in separate script for manual release ([#366](https://github.com/matttrach/terraform-provider-file/issues/366)) ([ad3faa5](https://github.com/matttrach/terraform-provider-file/commit/ad3faa59a0dba601bfa23c777cd6b4b977ec6097))
* Reduce the frequency of tracking issue workflow ([#275](https://github.com/matttrach/terraform-provider-file/issues/275)) ([dde2fa2](https://github.com/matttrach/terraform-provider-file/commit/dde2fa26de7c60926c9246b464c8dcfc7ee24cf8))
* refactor agentic framework ([#432](https://github.com/matttrach/terraform-provider-file/issues/432)) ([eb24659](https://github.com/matttrach/terraform-provider-file/commit/eb246594c3714dffee2163b9ea3297da7e2564ce))
* refactor release to release from main, make scripts executable ([#327](https://github.com/matttrach/terraform-provider-file/issues/327)) ([279a8a2](https://github.com/matttrach/terraform-provider-file/commit/279a8a24ddc1728729e07f8a48ea902a84050212))
* refactor workflows using new standard ([#325](https://github.com/matttrach/terraform-provider-file/issues/325)) ([3e5b86b](https://github.com/matttrach/terraform-provider-file/commit/3e5b86be263930b599543947235188d528d719e2))
* release please no longer creates releases ([#359](https://github.com/matttrach/terraform-provider-file/issues/359)) ([f4ff60a](https://github.com/matttrach/terraform-provider-file/commit/f4ff60ac41d6580e2281f363a1828345ef409218))
* remote workflow script pathing ([#334](https://github.com/matttrach/terraform-provider-file/issues/334)) ([054d1a8](https://github.com/matttrach/terraform-provider-file/commit/054d1a80bfde0257b214704fcd9517932f97600c))
* remove all to prevent missing file errors ([#216](https://github.com/matttrach/terraform-provider-file/issues/216)) ([2301db7](https://github.com/matttrach/terraform-provider-file/commit/2301db76c498fe58d5da63e791409d3f5908c047))
* remove backport info from pr template ([#35](https://github.com/matttrach/terraform-provider-file/issues/35)) ([147a1e4](https://github.com/matttrach/terraform-provider-file/commit/147a1e4509e08aefc75054cd90d88caf53e10cc9))
* remove console line ([#41](https://github.com/matttrach/terraform-provider-file/issues/41)) ([d59cbcd](https://github.com/matttrach/terraform-provider-file/commit/d59cbcd61aba8d43de8201e1dea6d0aa8c530e2a))
* remove console log and change count property ([#39](https://github.com/matttrach/terraform-provider-file/issues/39)) ([e9ac9a9](https://github.com/matttrach/terraform-provider-file/commit/e9ac9a95c3e5a1abe6507ce9f517906a0310cab1))
* remove depth argument when looking for tag sha ([#373](https://github.com/matttrach/terraform-provider-file/issues/373)) ([1adf9a0](https://github.com/matttrach/terraform-provider-file/commit/1adf9a09f5f22365471d8240d1df0a563a7a6b70))
* remove temp testing code ([#329](https://github.com/matttrach/terraform-provider-file/issues/329)) ([4f20e8e](https://github.com/matttrach/terraform-provider-file/commit/4f20e8ea5aa984fff6fa597778a2b8ed5e151493))
* remove try ([#31](https://github.com/matttrach/terraform-provider-file/issues/31)) ([6e7bc56](https://github.com/matttrach/terraform-provider-file/commit/6e7bc56d5366baab8a2376cc687730aa5ee88ae4))
* remove unnecessary data ([#45](https://github.com/matttrach/terraform-provider-file/issues/45)) ([f12f1c0](https://github.com/matttrach/terraform-provider-file/commit/f12f1c05f50d492692ba8d7d2f8c7e4b7149e864))
* replace logging with structured tool cards and mandatory topics ([#447](https://github.com/matttrach/terraform-provider-file/issues/447)) ([87b283f](https://github.com/matttrach/terraform-provider-file/commit/87b283f49de31c2984c26e457382356b824f48ff))
* replace security hooks and simplify docs ([#445](https://github.com/matttrach/terraform-provider-file/issues/445)) ([58d3abe](https://github.com/matttrach/terraform-provider-file/commit/58d3abe78784a7b36efb2f984f4f3e0c4256afc7))
* resolve client and protection flaws ([#113](https://github.com/matttrach/terraform-provider-file/issues/113)) ([a839769](https://github.com/matttrach/terraform-provider-file/commit/a839769d2aafd6217388358d0e8c2f229d5e2b44))
* resolve critical review comments and validate hooks ([#420](https://github.com/matttrach/terraform-provider-file/issues/420)) ([a58903f](https://github.com/matttrach/terraform-provider-file/commit/a58903f5f5031f99eaf2175673d002edddf8acfd))
* resolve issues with rc releases and release testing ([#354](https://github.com/matttrach/terraform-provider-file/issues/354)) ([ce43258](https://github.com/matttrach/terraform-provider-file/commit/ce43258cb3c560daf58e06b641c4dbf419a14a06))
* resolve lint and test errors ([#434](https://github.com/matttrach/terraform-provider-file/issues/434)) ([be52786](https://github.com/matttrach/terraform-provider-file/commit/be527868ac4cb596f56b63f7637ec6b946fe1a9e))
* resolve merge conflicts in backport ([#50](https://github.com/matttrach/terraform-provider-file/issues/50)) ([b79b58c](https://github.com/matttrach/terraform-provider-file/commit/b79b58c5d4e4d8ca1c1fcba467a290cca0172df9))
* resolve supply chain vulnerabilities ([#257](https://github.com/matttrach/terraform-provider-file/issues/257)) ([a4e9f26](https://github.com/matttrach/terraform-provider-file/commit/a4e9f2677bbc97b20523451f163a21f111574980))
* resolve tagging issues in the manual release workflow ([#365](https://github.com/matttrach/terraform-provider-file/issues/365)) ([de70615](https://github.com/matttrach/terraform-provider-file/commit/de706151d9d26bea1fe4a3cf5c682f4b55936909))
* restrict goreleaser generating rc releases ([#230](https://github.com/matttrach/terraform-provider-file/issues/230)) ([1d94e1a](https://github.com/matttrach/terraform-provider-file/commit/1d94e1ad263fb6ac6b9095d2e157642bb09a70bb))
* sanitize go releaser inputs ([#346](https://github.com/matttrach/terraform-provider-file/issues/346)) ([7ec2cae](https://github.com/matttrach/terraform-provider-file/commit/7ec2cae68b22215ead004ae951385289f69dbc16))
* set specific permissions on release workflow ([#55](https://github.com/matttrach/terraform-provider-file/issues/55)) ([90d32af](https://github.com/matttrach/terraform-provider-file/commit/90d32af4353b7c8f18fa5ef53efa4c601b8557b3))
* sort directory file info objects ([#209](https://github.com/matttrach/terraform-provider-file/issues/209)) ([ff5bc8d](https://github.com/matttrach/terraform-provider-file/commit/ff5bc8dc7e07b22641feb7f72848bc003f0d678e))
* strip system.md to communication rules and fix promise path bug ([#428](https://github.com/matttrach/terraform-provider-file/issues/428)) ([46aabbb](https://github.com/matttrach/terraform-provider-file/commit/46aabbb981a3b88109893d4807e7db509548d8fa))
* tag the draft release for goreleaser ([#303](https://github.com/matttrach/terraform-provider-file/issues/303)) ([6655ade](https://github.com/matttrach/terraform-provider-file/commit/6655ade2f75166466981ff7a371ec381cd530bea))
* tell release please not to skip the release ([#97](https://github.com/matttrach/terraform-provider-file/issues/97)) ([3bb1331](https://github.com/matttrach/terraform-provider-file/commit/3bb1331374fc2733745eb4e345f9778dff3fb552))
* temp file collisions ([#235](https://github.com/matttrach/terraform-provider-file/issues/235)) ([0b40f57](https://github.com/matttrach/terraform-provider-file/commit/0b40f575e6b76ed5b2fa56a148b1ce053e65b936))
* try setting permissions at job level ([#59](https://github.com/matttrach/terraform-provider-file/issues/59)) ([aa51770](https://github.com/matttrach/terraform-provider-file/commit/aa517700c1772c027df28ed603b8f9612093a1ee))
* typo in backport pr script ([#117](https://github.com/matttrach/terraform-provider-file/issues/117)) ([02c56ea](https://github.com/matttrach/terraform-provider-file/commit/02c56ea5ef8aa8a71eaa27a5cb581f2a8529d77e))
* update actions GitHub script and setup go ([#168](https://github.com/matttrach/terraform-provider-file/issues/168)) ([4e9fa0c](https://github.com/matttrach/terraform-provider-file/commit/4e9fa0cca9e496452c264dacbab1a4dcc47802ee))
* update goreleaser config with some troubleshooting information ([#344](https://github.com/matttrach/terraform-provider-file/issues/344)) ([136b3f1](https://github.com/matttrach/terraform-provider-file/commit/136b3f112dd30dfb92bb7060de8f695a475394f4))
* update hooks, rules, skills, workflows, and settings ([#379](https://github.com/matttrach/terraform-provider-file/issues/379)) ([bea5351](https://github.com/matttrach/terraform-provider-file/commit/bea5351f3d8f1642b8bec857f1fbceb7af398c80))
* update nix ([#286](https://github.com/matttrach/terraform-provider-file/issues/286)) ([4509279](https://github.com/matttrach/terraform-provider-file/commit/4509279071764cac4add5bd9852040cb2c25b292))
* update pull request template ([#22](https://github.com/matttrach/terraform-provider-file/issues/22)) ([96b5e8c](https://github.com/matttrach/terraform-provider-file/commit/96b5e8c36fafd31c67d29b99ec25662d42b02798))
* update readme with process for releasing workflow changes ([#372](https://github.com/matttrach/terraform-provider-file/issues/372)) ([752c5c4](https://github.com/matttrach/terraform-provider-file/commit/752c5c44302c43fc2c95904b59e42828d1d54df3))
* update tools package ([#278](https://github.com/matttrach/terraform-provider-file/issues/278)) ([17c7e3c](https://github.com/matttrach/terraform-provider-file/commit/17c7e3ce1f6d71d6da875f1ad819ec2cfd4b7a05))
* upgrade CI, improve file handling in client ([#263](https://github.com/matttrach/terraform-provider-file/issues/263)) ([4f94161](https://github.com/matttrach/terraform-provider-file/commit/4f9416139aeda55360dd2714f8d73e426fe5d157))
* upgrade commit message validation to allow scopes and enforce product-boundary semver safety ([#378](https://github.com/matttrach/terraform-provider-file/issues/378)) ([4260634](https://github.com/matttrach/terraform-provider-file/commit/4260634eb14ca5659a97e042b214e3521f664f45))
* use a different context ([#16](https://github.com/matttrach/terraform-provider-file/issues/16)) ([55f8f9a](https://github.com/matttrach/terraform-provider-file/commit/55f8f9aee6a515d0baeb23c76fe3719c8a4c8587))
* use API directly to query issues ([#37](https://github.com/matttrach/terraform-provider-file/issues/37)) ([d63321b](https://github.com/matttrach/terraform-provider-file/commit/d63321b3e3b4b533403a3fe2da39e897359fce99))
* use existing draft go release config ([#308](https://github.com/matttrach/terraform-provider-file/issues/308)) ([640b39c](https://github.com/matttrach/terraform-provider-file/commit/640b39c4c2f8c3a5796749eed38d4e09020ced89))
* Use more advanced release configuration ([#75](https://github.com/matttrach/terraform-provider-file/issues/75)) ([5078fda](https://github.com/matttrach/terraform-provider-file/commit/5078fdae03a05071796a46b3466f6ee1c6409a6d))
* use new path to attach sub issue ([#9](https://github.com/matttrach/terraform-provider-file/issues/9)) ([814c480](https://github.com/matttrach/terraform-provider-file/commit/814c480d602f25cdf7f4e14e27a8344d8a245e0b))
* use new search API and handle empty label ([#34](https://github.com/matttrach/terraform-provider-file/issues/34)) ([c4dad54](https://github.com/matttrach/terraform-provider-file/commit/c4dad54b852a60ec115f2309eaa4bb1c78751912))
* use octal escapes for non-printing characters in dynamic prompt ([#417](https://github.com/matttrach/terraform-provider-file/issues/417)) ([c0d94b5](https://github.com/matttrach/terraform-provider-file/commit/c0d94b550886e36d80630481412a97e2b26392f3))
* use rest request to get sub issues ([#33](https://github.com/matttrach/terraform-provider-file/issues/33)) ([3cb32e0](https://github.com/matttrach/terraform-provider-file/commit/3cb32e0d3da37d212979db230de39911a47fa3d4))
* use the API endpoint to attach the sub issue ([#11](https://github.com/matttrach/terraform-provider-file/issues/11)) ([7aeb11c](https://github.com/matttrach/terraform-provider-file/commit/7aeb11cd143e63a15971df2b4bf1f1b32d979b77))
* use the full payload issue ([#15](https://github.com/matttrach/terraform-provider-file/issues/15)) ([7a2ebd9](https://github.com/matttrach/terraform-provider-file/commit/7a2ebd955e0166cc4ca3ec285aa904989cc43948))
* use the proper variable name ([#18](https://github.com/matttrach/terraform-provider-file/issues/18)) ([3d6c9eb](https://github.com/matttrach/terraform-provider-file/commit/3d6c9eb5bbfd3dcbd66023ac16d02b5edf8df556))
* work around draft release ([#294](https://github.com/matttrach/terraform-provider-file/issues/294)) ([8d7abdc](https://github.com/matttrach/terraform-provider-file/commit/8d7abdc62f33bcbce4863029004607ee00ef3989))


### Miscellaneous Chores

* release v1.0.0 ([eb68f77](https://github.com/matttrach/terraform-provider-file/commit/eb68f779005a7aa5ac51221db84d87d92f65feee))
* release v2.2.0 ([#226](https://github.com/matttrach/terraform-provider-file/issues/226)) ([c7ad518](https://github.com/matttrach/terraform-provider-file/commit/c7ad518bbcf74a59043806de050e84ab749225bf))
* **release:** bumping version number ([#139](https://github.com/matttrach/terraform-provider-file/issues/139)) ([6a43cc6](https://github.com/matttrach/terraform-provider-file/commit/6a43cc60fce1a61af5fdff2066006b8357a852a0))
* Set the release version ([#333](https://github.com/matttrach/terraform-provider-file/issues/333)) ([b1a5378](https://github.com/matttrach/terraform-provider-file/commit/b1a53788b0a66e52e5ecc6dcf393e9f536d95423))

## [2.4.17](https://github.com/rancher/terraform-provider-file/compare/v2.4.16...v2.4.17) (2026-08-05)

### Bug Fixes

- add retry and backoff logic when publishing releases ([#374](https://github.com/rancher/terraform-provider-file/issues/374)) ([ff2b1ba](https://github.com/rancher/terraform-provider-file/commit/ff2b1bafe0c7334454af2ee2d59bceecb2cd15b5))
- add scheduled auto-merge and Copilot AI squash-merge ([#377](https://github.com/rancher/terraform-provider-file/issues/377)) ([1ebde79](https://github.com/rancher/terraform-provider-file/commit/1ebde79e8666d0932a9d0dc996930988168104ef))
- look for exact tag, grep was finding rc tags ([#371](https://github.com/rancher/terraform-provider-file/issues/371)) ([796aab0](https://github.com/rancher/terraform-provider-file/commit/796aab074d45bd0b3f57a717f421bf7c1ee074d9))
- remove depth argument when looking for tag sha ([#373](https://github.com/rancher/terraform-provider-file/issues/373)) ([1adf9a0](https://github.com/rancher/terraform-provider-file/commit/1adf9a09f5f22365471d8240d1df0a563a7a6b70))
- update hooks, rules, skills, workflows, and settings ([#379](https://github.com/rancher/terraform-provider-file/issues/379)) ([bea5351](https://github.com/rancher/terraform-provider-file/commit/bea5351f3d8f1642b8bec857f1fbceb7af398c80))
- update readme with process for releasing workflow changes ([#372](https://github.com/rancher/terraform-provider-file/issues/372)) ([752c5c4](https://github.com/rancher/terraform-provider-file/commit/752c5c44302c43fc2c95904b59e42828d1d54df3))
- upgrade commit message validation to allow scopes and enforce product-boundary semver safety ([#378](https://github.com/rancher/terraform-provider-file/issues/378)) ([4260634](https://github.com/rancher/terraform-provider-file/commit/4260634eb14ca5659a97e042b214e3521f664f45))

## [2.4.16](https://github.com/rancher/terraform-provider-file/compare/v2.4.15...v2.4.16) (2026-07-30)

### Bug Fixes

- add a new goreleaser config for manual releases ([#368](https://github.com/rancher/terraform-provider-file/issues/368)) ([1d18a97](https://github.com/rancher/terraform-provider-file/commit/1d18a976dd313703cb52e5ea90b2ce753ea529ff))
- fix full release by properly collecting release please output ([#363](https://github.com/rancher/terraform-provider-file/issues/363)) ([00314b2](https://github.com/rancher/terraform-provider-file/commit/00314b24816b3668cc2ef37f528dec980e69d634))
- fix tag verification in tag creation for manual release ([#367](https://github.com/rancher/terraform-provider-file/issues/367)) ([95c85a9](https://github.com/rancher/terraform-provider-file/commit/95c85a9d3ec34cbc7de55b41ddb5f155786f4e7a))
- give goreleaser full tag history ([#369](https://github.com/rancher/terraform-provider-file/issues/369)) ([b9628ff](https://github.com/rancher/terraform-provider-file/commit/b9628ffcc2f00c0580b85b2fd983651464d9723d))
- move checkout higher in the manual release steps ([#364](https://github.com/rancher/terraform-provider-file/issues/364)) ([c2f3714](https://github.com/rancher/terraform-provider-file/commit/c2f37140a88b9eee888e2b522494eb3053322130))
- push tag in separate script for manual release ([#366](https://github.com/rancher/terraform-provider-file/issues/366)) ([ad3faa5](https://github.com/rancher/terraform-provider-file/commit/ad3faa59a0dba601bfa23c777cd6b4b977ec6097))
- resolve tagging issues in the manual release workflow ([#365](https://github.com/rancher/terraform-provider-file/issues/365)) ([de70615](https://github.com/rancher/terraform-provider-file/commit/de706151d9d26bea1fe4a3cf5c682f4b55936909))

## [2.4.15](https://github.com/rancher/terraform-provider-file/compare/v2.4.14...v2.4.15) (2026-07-29)

### Bug Fixes

- add aws credentials for full tests ([#361](https://github.com/rancher/terraform-provider-file/issues/361)) ([b45fb5f](https://github.com/rancher/terraform-provider-file/commit/b45fb5fc31424323ed9d61d4fb38ea545475a75b))
- give id-token privileges to generate token ([#362](https://github.com/rancher/terraform-provider-file/issues/362)) ([51327d1](https://github.com/rancher/terraform-provider-file/commit/51327d17d62976140f6e25e0a89b3689b098fadd))
- release please no longer creates releases ([#359](https://github.com/rancher/terraform-provider-file/issues/359)) ([f4ff60a](https://github.com/rancher/terraform-provider-file/commit/f4ff60ac41d6580e2281f363a1828345ef409218))

## [2.4.14](https://github.com/rancher/terraform-provider-file/compare/v2.4.13...v2.4.14) (2026-07-29)

### Bug Fixes

- add checkout before release-please and add force-tag-creation ([#357](https://github.com/rancher/terraform-provider-file/issues/357)) ([b9915ee](https://github.com/rancher/terraform-provider-file/commit/b9915ee28e99b003859ae3d91ccceb72b4b6bf51))

## [2.4.13](https://github.com/rancher/terraform-provider-file/compare/v2.4.12...v2.4.13) (2026-07-29)

### Bug Fixes

- fix release-please config putting draft in packages ([#356](https://github.com/rancher/terraform-provider-file/issues/356)) ([8445da7](https://github.com/rancher/terraform-provider-file/commit/8445da7526999445cd8337d3e633f282669bcf52))
- resolve issues with rc releases and release testing ([#354](https://github.com/rancher/terraform-provider-file/issues/354)) ([ce43258](https://github.com/rancher/terraform-provider-file/commit/ce43258cb3c560daf58e06b641c4dbf419a14a06))

## [2.4.12](https://github.com/rancher/terraform-provider-file/compare/v2.4.11...v2.4.12) (2026-07-29)

### Bug Fixes

- pass version to local tag script ([#352](https://github.com/rancher/terraform-provider-file/issues/352)) ([29665a7](https://github.com/rancher/terraform-provider-file/commit/29665a7ac93ae7c2db9660af8df1e23fa2b66a46))

## [2.4.11](https://github.com/rancher/terraform-provider-file/compare/v2.4.10...v2.4.11) (2026-07-29)

### Bug Fixes

- fix release please config and create local tag for goreleaser ([#350](https://github.com/rancher/terraform-provider-file/issues/350)) ([a57c6fb](https://github.com/rancher/terraform-provider-file/commit/a57c6fbe9810d7a7d4adec4523e74d9cadfce79d))

## [2.4.10](https://github.com/rancher/terraform-provider-file/compare/v2.4.9...v2.4.10) (2026-07-29)

### Bug Fixes

- extract proper secret id from keyring ([#348](https://github.com/rancher/terraform-provider-file/issues/348)) ([80140ec](https://github.com/rancher/terraform-provider-file/commit/80140ecad7e6fdd1b8b5874257de9dc4bd0b2468))

## [2.4.9](https://github.com/rancher/terraform-provider-file/compare/v2.4.8...v2.4.9) (2026-07-29)

### Bug Fixes

- sanitize go releaser inputs ([#346](https://github.com/rancher/terraform-provider-file/issues/346)) ([7ec2cae](https://github.com/rancher/terraform-provider-file/commit/7ec2cae68b22215ead004ae951385289f69dbc16))

## [2.4.8](https://github.com/rancher/terraform-provider-file/compare/v2.4.7...v2.4.8) (2026-07-28)

### Bug Fixes

- update goreleaser config with some troubleshooting information ([#344](https://github.com/rancher/terraform-provider-file/issues/344)) ([136b3f1](https://github.com/rancher/terraform-provider-file/commit/136b3f112dd30dfb92bb7060de8f695a475394f4))

## [2.4.7](https://github.com/rancher/terraform-provider-file/compare/v2.4.6...v2.4.7) (2026-07-24)

### Bug Fixes

- pass github token to releaser and fix release tests ([#342](https://github.com/rancher/terraform-provider-file/issues/342)) ([ce54b27](https://github.com/rancher/terraform-provider-file/commit/ce54b277c534cc86143a51c230d080ea183ad9c2))

## [2.4.6](https://github.com/rancher/terraform-provider-file/compare/v2.4.5...v2.4.6) (2026-07-24)

### Bug Fixes

- combine GPG import and GoReleaser steps ([#340](https://github.com/rancher/terraform-provider-file/issues/340)) ([af5f461](https://github.com/rancher/terraform-provider-file/commit/af5f4610f7a4cfc00568e0a2b9d819596fa64ec1))

## [2.4.5](https://github.com/rancher/terraform-provider-file/compare/v2.4.4...v2.4.5) (2026-07-23)

### Bug Fixes

- add temp nix script to gitignore for release ([#338](https://github.com/rancher/terraform-provider-file/issues/338)) ([82cd2e9](https://github.com/rancher/terraform-provider-file/commit/82cd2e96c55d07af6eca62be135d37b3b18a0276))

## [2.4.4](https://github.com/rancher/terraform-provider-file/compare/v2.4.3...v2.4.4) (2026-07-23)

### Bug Fixes

- add gpg environment variables to nix ([#336](https://github.com/rancher/terraform-provider-file/issues/336)) ([3e4eb27](https://github.com/rancher/terraform-provider-file/commit/3e4eb2726aa438218877da5f529547774cfad45d))

## [2.4.3](https://github.com/rancher/terraform-provider-file/compare/v2.4.2...v2.4.3) (2026-07-23)

### Bug Fixes

- remote workflow script pathing ([#334](https://github.com/rancher/terraform-provider-file/issues/334)) ([054d1a8](https://github.com/rancher/terraform-provider-file/commit/054d1a80bfde0257b214704fcd9517932f97600c))

## [2.4.2](https://github.com/rancher/terraform-provider-file/compare/v1.1.0-rc.0...v2.4.2) (2026-07-23)

### Features

- fix immutable release ([#268](https://github.com/rancher/terraform-provider-file/issues/268)) ([714b4b4](https://github.com/rancher/terraform-provider-file/commit/714b4b425a33d8f6d238dec9e0262277ef97ef13))
- update flake ([#183](https://github.com/rancher/terraform-provider-file/issues/183)) ([d7c83ba](https://github.com/rancher/terraform-provider-file/commit/d7c83ba1ea391a722e56f788cdd5e600c2b260bd))

### Bug Fixes

- add a new testing harness to validate OS and kernel issues ([#328](https://github.com/rancher/terraform-provider-file/issues/328)) ([03109e7](https://github.com/rancher/terraform-provider-file/commit/03109e7b365c5d2e0dce7e49dd5a1bd1397d92d2))
- add agentic framework, update nix flake, and remove workflows ([#322](https://github.com/rancher/terraform-provider-file/issues/322)) ([0698106](https://github.com/rancher/terraform-provider-file/commit/0698106aa2ae08dfa3f476a8759210f862d6ed28))
- alter release-please config to release from main ([#331](https://github.com/rancher/terraform-provider-file/issues/331)) ([5e89ad0](https://github.com/rancher/terraform-provider-file/commit/5e89ad026a4eb0d9aed37e1f6e9a539df89f4e04))
- Change how we detect release please status ([#289](https://github.com/rancher/terraform-provider-file/issues/289)) ([4061dcd](https://github.com/rancher/terraform-provider-file/commit/4061dcdefa636a138fd38c6194f11cf7832c8de8))
- consolidate workflows, remove spinning, add acceptance test to pr ([#330](https://github.com/rancher/terraform-provider-file/issues/330)) ([60c17f4](https://github.com/rancher/terraform-provider-file/commit/60c17f436ebca00ebb35904fe871fa3a750eec89))
- fix release and release candidate race ([#221](https://github.com/rancher/terraform-provider-file/issues/221)) ([2c3dbd8](https://github.com/rancher/terraform-provider-file/commit/2c3dbd87ce6dc72a391fd929adc8387da2b48ad2))
- flipped conditional ([#291](https://github.com/rancher/terraform-provider-file/issues/291)) ([a5caba4](https://github.com/rancher/terraform-provider-file/commit/a5caba4244a61664cb97e30e19116d224ce480f7))
- goreleaser tag race condition ([#188](https://github.com/rancher/terraform-provider-file/issues/188)) ([bd0cb43](https://github.com/rancher/terraform-provider-file/commit/bd0cb434015ada8152945edba1d70fe9f0cee71f))
- install nix ([#298](https://github.com/rancher/terraform-provider-file/issues/298)) ([2232125](https://github.com/rancher/terraform-provider-file/commit/2232125dff20f716ead2ffd72f1707482124fc3f))
- publish manual releases properly ([#281](https://github.com/rancher/terraform-provider-file/issues/281)) ([e5a8353](https://github.com/rancher/terraform-provider-file/commit/e5a835382223b78388e70b6e40e1125722e8c07f))
- Reduce the frequency of tracking issue workflow ([#275](https://github.com/rancher/terraform-provider-file/issues/275)) ([dde2fa2](https://github.com/rancher/terraform-provider-file/commit/dde2fa26de7c60926c9246b464c8dcfc7ee24cf8))
- refactor release to release from main, make scripts executable ([#327](https://github.com/rancher/terraform-provider-file/issues/327)) ([279a8a2](https://github.com/rancher/terraform-provider-file/commit/279a8a24ddc1728729e07f8a48ea902a84050212))
- refactor workflows using new standard ([#325](https://github.com/rancher/terraform-provider-file/issues/325)) ([3e5b86b](https://github.com/rancher/terraform-provider-file/commit/3e5b86be263930b599543947235188d528d719e2))
- remove all to prevent missing file errors ([#216](https://github.com/rancher/terraform-provider-file/issues/216)) ([2301db7](https://github.com/rancher/terraform-provider-file/commit/2301db76c498fe58d5da63e791409d3f5908c047))
- remove temp testing code ([#329](https://github.com/rancher/terraform-provider-file/issues/329)) ([4f20e8e](https://github.com/rancher/terraform-provider-file/commit/4f20e8ea5aa984fff6fa597778a2b8ed5e151493))
- resolve supply chain vulnerabilities ([#257](https://github.com/rancher/terraform-provider-file/issues/257)) ([a4e9f26](https://github.com/rancher/terraform-provider-file/commit/a4e9f2677bbc97b20523451f163a21f111574980))
- restrict goreleaser generating rc releases ([#230](https://github.com/rancher/terraform-provider-file/issues/230)) ([1d94e1a](https://github.com/rancher/terraform-provider-file/commit/1d94e1ad263fb6ac6b9095d2e157642bb09a70bb))
- sort directory file info objects ([#209](https://github.com/rancher/terraform-provider-file/issues/209)) ([ff5bc8d](https://github.com/rancher/terraform-provider-file/commit/ff5bc8dc7e07b22641feb7f72848bc003f0d678e))
- tag the draft release for goreleaser ([#303](https://github.com/rancher/terraform-provider-file/issues/303)) ([6655ade](https://github.com/rancher/terraform-provider-file/commit/6655ade2f75166466981ff7a371ec381cd530bea))
- temp file collisions ([#235](https://github.com/rancher/terraform-provider-file/issues/235)) ([0b40f57](https://github.com/rancher/terraform-provider-file/commit/0b40f575e6b76ed5b2fa56a148b1ce053e65b936))
- update nix ([#286](https://github.com/rancher/terraform-provider-file/issues/286)) ([4509279](https://github.com/rancher/terraform-provider-file/commit/4509279071764cac4add5bd9852040cb2c25b292))
- update tools package ([#278](https://github.com/rancher/terraform-provider-file/issues/278)) ([17c7e3c](https://github.com/rancher/terraform-provider-file/commit/17c7e3ce1f6d71d6da875f1ad819ec2cfd4b7a05))
- upgrade CI, improve file handling in client ([#263](https://github.com/rancher/terraform-provider-file/issues/263)) ([4f94161](https://github.com/rancher/terraform-provider-file/commit/4f9416139aeda55360dd2714f8d73e426fe5d157))
- use existing draft go release config ([#308](https://github.com/rancher/terraform-provider-file/issues/308)) ([640b39c](https://github.com/rancher/terraform-provider-file/commit/640b39c4c2f8c3a5796749eed38d4e09020ced89))
- work around draft release ([#294](https://github.com/rancher/terraform-provider-file/issues/294)) ([8d7abdc](https://github.com/rancher/terraform-provider-file/commit/8d7abdc62f33bcbce4863029004607ee00ef3989))

### Miscellaneous Chores

- release v1.0.0 ([eb68f77](https://github.com/rancher/terraform-provider-file/commit/eb68f779005a7aa5ac51221db84d87d92f65feee))
- release v2.2.0 ([#226](https://github.com/rancher/terraform-provider-file/issues/226)) ([c7ad518](https://github.com/rancher/terraform-provider-file/commit/c7ad518bbcf74a59043806de050e84ab749225bf))
- Set the release version ([#333](https://github.com/rancher/terraform-provider-file/issues/333)) ([b1a5378](https://github.com/rancher/terraform-provider-file/commit/b1a53788b0a66e52e5ecc6dcf393e9f536d95423))

## [2.4.1](https://github.com/rancher/terraform-provider-file/compare/v2.4.0...v2.4.1) (2026-05-20)

### Bug Fixes

- use existing draft go release config ([#308](https://github.com/rancher/terraform-provider-file/issues/308)) ([#311](https://github.com/rancher/terraform-provider-file/issues/311)) ([02b80c2](https://github.com/rancher/terraform-provider-file/commit/02b80c2659c78ca3fe6075c62ed70281b97bd5bd))

## [2.4.0](https://github.com/rancher/terraform-provider-file/compare/v2.4.0...v2.4.0) (2026-05-20)

### ⚠ BREAKING CHANGES

- Add local directory management ([#201](https://github.com/rancher/terraform-provider-file/issues/201)) (#204)

### Features

- add data sources and organize code ([#148](https://github.com/rancher/terraform-provider-file/issues/148)) ([b0b84c1](https://github.com/rancher/terraform-provider-file/commit/b0b84c140972cc32303c2ce588a16f3cf867525d))
- Add local directory management ([#201](https://github.com/rancher/terraform-provider-file/issues/201)) ([#204](https://github.com/rancher/terraform-provider-file/issues/204)) ([6a781ea](https://github.com/rancher/terraform-provider-file/commit/6a781ea7fd67723bbfd9ab99a2db38d59df734e8))
- add snapshot compression and decompression ([#159](https://github.com/rancher/terraform-provider-file/issues/159)) ([fc79fb6](https://github.com/rancher/terraform-provider-file/commit/fc79fb629148d5d3333ec053e0f80173d8c6146d))
- add snapshots ([#153](https://github.com/rancher/terraform-provider-file/issues/153)) ([42322ba](https://github.com/rancher/terraform-provider-file/commit/42322babc8324adf304c9466f6b1ba39517ca588))
- fix immutable release ([#268](https://github.com/rancher/terraform-provider-file/issues/268)) ([#274](https://github.com/rancher/terraform-provider-file/issues/274)) ([c3af611](https://github.com/rancher/terraform-provider-file/commit/c3af6113fb7e7ba5f1a9ff6baaccf49f34fde6d4))
- make file and snapshot contents sensitive ([#163](https://github.com/rancher/terraform-provider-file/issues/163)) ([f9beb35](https://github.com/rancher/terraform-provider-file/commit/f9beb35bca9dbd2dbf04098f64a7a18e84b1f627))
- update flake ([#183](https://github.com/rancher/terraform-provider-file/issues/183)) ([#186](https://github.com/rancher/terraform-provider-file/issues/186)) ([fd8bd23](https://github.com/rancher/terraform-provider-file/commit/fd8bd232cd0b20fca859fc3fe97c8e7494b08f72))

### Bug Fixes

- abstract OS file functions ([#6](https://github.com/rancher/terraform-provider-file/issues/6)) ([3ad0663](https://github.com/rancher/terraform-provider-file/commit/3ad0663037a4d1892a576f7181d5c9a8daaa36d8))
- add a new workflow for release candidates ([#93](https://github.com/rancher/terraform-provider-file/issues/93)) ([f50cbce](https://github.com/rancher/terraform-provider-file/commit/f50cbceeeeeb177fc4504bb5a639a042e5b09258))
- add automation to generate sub issues ([#7](https://github.com/rancher/terraform-provider-file/issues/7)) ([5f092ac](https://github.com/rancher/terraform-provider-file/commit/5f092ac3528b11da66e52ebaa05783f7d4967544))
- add back port pr ([#27](https://github.com/rancher/terraform-provider-file/issues/27)) ([f11e0f2](https://github.com/rancher/terraform-provider-file/commit/f11e0f2d0f56e583315447695c15c4159893a134))
- add checkout action before release please ([#101](https://github.com/rancher/terraform-provider-file/issues/101)) ([eb61848](https://github.com/rancher/terraform-provider-file/commit/eb6184873ccfda7367f605bbe2fbc5b032990e38))
- add console line converting object to string ([#42](https://github.com/rancher/terraform-provider-file/issues/42)) ([91ed4c1](https://github.com/rancher/terraform-provider-file/commit/91ed4c1e6d92d90b46ead078b1a775ad311ee602))
- add console line to see context ([#13](https://github.com/rancher/terraform-provider-file/issues/13)) ([b22c62a](https://github.com/rancher/terraform-provider-file/commit/b22c62a00d0ebb2292a36f3b49b58e71732b86e7))
- add console log to check context ([#38](https://github.com/rancher/terraform-provider-file/issues/38)) ([f7af5f9](https://github.com/rancher/terraform-provider-file/commit/f7af5f97cdff11919a361467df7d00e273a866c5))
- add manual backport workflow ([#128](https://github.com/rancher/terraform-provider-file/issues/128)) ([c57fe6a](https://github.com/rancher/terraform-provider-file/commit/c57fe6af0289d48f88984127897ad84327beff61))
- add release secrets from vault ([#2](https://github.com/rancher/terraform-provider-file/issues/2)) ([e5ffcc1](https://github.com/rancher/terraform-provider-file/commit/e5ffcc11a56d3b4d38fdbed0ecdb02edc587e7af))
- add team members individually to issue ([#40](https://github.com/rancher/terraform-provider-file/issues/40)) ([da1738b](https://github.com/rancher/terraform-provider-file/commit/da1738bbb0598cf3102709f1c24465cb1e9b5bc1))
- add write access to the actions permission ([#63](https://github.com/rancher/terraform-provider-file/issues/63)) ([c4c615a](https://github.com/rancher/terraform-provider-file/commit/c4c615ade0197f44adaaaac138b06f96e464d206))
- assign users to main pr ([#25](https://github.com/rancher/terraform-provider-file/issues/25)) ([ade5add](https://github.com/rancher/terraform-provider-file/commit/ade5addd2bc38b9694aa1a873cea1db8305d8245))
- backport [#263](https://github.com/rancher/terraform-provider-file/issues/263), update, and format ([#277](https://github.com/rancher/terraform-provider-file/issues/277)) ([2dfdb32](https://github.com/rancher/terraform-provider-file/commit/2dfdb32474a870fcf230a8df734ad1c72d87fce0))
- backport PR need individual assignees ([#88](https://github.com/rancher/terraform-provider-file/issues/88)) ([66b964f](https://github.com/rancher/terraform-provider-file/commit/66b964f45ca543816423bdc41cc0d0bee73ccd58))
- bump action dependencies ([0533008](https://github.com/rancher/terraform-provider-file/commit/0533008f61d18a96f9107221c4df260280919a70))
- bump dependency from 8 to 27 in tools ([#29](https://github.com/rancher/terraform-provider-file/issues/29)) ([5e205de](https://github.com/rancher/terraform-provider-file/commit/5e205dec0c11fe197d6b23c260f34117587f317e))
- bump github.com/ulikunitz/xz from 0.5.10 to 0.5.14 in /test ([#126](https://github.com/rancher/terraform-provider-file/issues/126)) ([451a101](https://github.com/rancher/terraform-provider-file/commit/451a101355a87068280b1358e077b660a5d3cac7))
- Change how we detect release please status ([#289](https://github.com/rancher/terraform-provider-file/issues/289)) ([#290](https://github.com/rancher/terraform-provider-file/issues/290)) ([56f1a01](https://github.com/rancher/terraform-provider-file/commit/56f1a01dd48718c5f084308a801b811e95272a1b))
- correct sub issue address ([#47](https://github.com/rancher/terraform-provider-file/issues/47)) ([5c22091](https://github.com/rancher/terraform-provider-file/commit/5c220916e472616dbe55604c06b158428cdb0ede))
- correct the rc calculation ([#121](https://github.com/rancher/terraform-provider-file/issues/121)) ([e3164d8](https://github.com/rancher/terraform-provider-file/commit/e3164d8a78a228ef331e9dca8bc93e89c5a189ed))
- create a new array to save labels ([#36](https://github.com/rancher/terraform-provider-file/issues/36)) ([a9b314e](https://github.com/rancher/terraform-provider-file/commit/a9b314efd486e03d35dcf32a30f65d07ea1289dd))
- create issue when a pull request hits main ([#20](https://github.com/rancher/terraform-provider-file/issues/20)) ([241b72e](https://github.com/rancher/terraform-provider-file/commit/241b72e742810a3eecb26d0a8620c83e79686901))
- fix release and release candidate race ([#221](https://github.com/rancher/terraform-provider-file/issues/221)) ([#224](https://github.com/rancher/terraform-provider-file/issues/224)) ([5e03c25](https://github.com/rancher/terraform-provider-file/commit/5e03c25da8e9e3c20ceb5f678f81bc4a9d97fe65))
- flipped conditional ([#291](https://github.com/rancher/terraform-provider-file/issues/291)) ([#292](https://github.com/rancher/terraform-provider-file/issues/292)) ([0e7a471](https://github.com/rancher/terraform-provider-file/commit/0e7a471667610f4d4343113daa2cc68cbe45aa34))
- general workflow improvements ([#80](https://github.com/rancher/terraform-provider-file/issues/80)) ([b8de47c](https://github.com/rancher/terraform-provider-file/commit/b8de47c589a5ffba34cdb8da0e7841d76a5047a5))
- get version properly ([#109](https://github.com/rancher/terraform-provider-file/issues/109)) ([5fd4d8d](https://github.com/rancher/terraform-provider-file/commit/5fd4d8d555ea5a73219e6c91f91242979d5aef73))
- give issue write permissions ([#21](https://github.com/rancher/terraform-provider-file/issues/21)) ([6c10090](https://github.com/rancher/terraform-provider-file/commit/6c1009008dd1bf0539d2ac6d9340cc608de25054))
- goreleaser tag race condition ([#188](https://github.com/rancher/terraform-provider-file/issues/188)) ([#191](https://github.com/rancher/terraform-provider-file/issues/191)) ([9a652a5](https://github.com/rancher/terraform-provider-file/commit/9a652a5d22f7e5019f691b3b436e784318050c58))
- hard code the owner and repo name ([#132](https://github.com/rancher/terraform-provider-file/issues/132)) ([a92bd56](https://github.com/rancher/terraform-provider-file/commit/a92bd56465062720741e8b49ea5f5eeb7c7bf78f))
- improve release please configuration ([#84](https://github.com/rancher/terraform-provider-file/issues/84)) ([368f3fb](https://github.com/rancher/terraform-provider-file/commit/368f3fbb449be6b932401ea5f2bec94b9911fd0a))
- install nix ([#298](https://github.com/rancher/terraform-provider-file/issues/298)) ([#301](https://github.com/rancher/terraform-provider-file/issues/301)) ([5ce7f8d](https://github.com/rancher/terraform-provider-file/commit/5ce7f8da2a44923bce593ec3c088472f449d3a72))
- manually generate release candidate tag ([#105](https://github.com/rancher/terraform-provider-file/issues/105)) ([5d83b0d](https://github.com/rancher/terraform-provider-file/commit/5d83b0d27a275566b56f4819d174c2a89b574c32))
- move release please to release branches ([#4](https://github.com/rancher/terraform-provider-file/issues/4)) ([31c5a03](https://github.com/rancher/terraform-provider-file/commit/31c5a03e8f476f3e73215ff4c732e72d185c68d4))
- only pull credentials after the release ([#68](https://github.com/rancher/terraform-provider-file/issues/68)) ([7afdc3d](https://github.com/rancher/terraform-provider-file/commit/7afdc3da8290ab07e3aa444dcd6f0645410b9476))
- publish manual releases properly ([#281](https://github.com/rancher/terraform-provider-file/issues/281)) ([#284](https://github.com/rancher/terraform-provider-file/issues/284)) ([10ca7ba](https://github.com/rancher/terraform-provider-file/commit/10ca7ba98b466cb1ff7670195fba9b0f87d28599))
- release draft only ([#280](https://github.com/rancher/terraform-provider-file/issues/280)) ([257ab79](https://github.com/rancher/terraform-provider-file/commit/257ab79fe2b212a3429fa010715c932302f5e81e))
- remove all to prevent missing file errors ([#216](https://github.com/rancher/terraform-provider-file/issues/216)) ([#219](https://github.com/rancher/terraform-provider-file/issues/219)) ([565e883](https://github.com/rancher/terraform-provider-file/commit/565e88370bb1ab36445f2be7c9a885d582c641ae))
- remove backport info from pr template ([#35](https://github.com/rancher/terraform-provider-file/issues/35)) ([147a1e4](https://github.com/rancher/terraform-provider-file/commit/147a1e4509e08aefc75054cd90d88caf53e10cc9))
- remove console line ([#41](https://github.com/rancher/terraform-provider-file/issues/41)) ([d59cbcd](https://github.com/rancher/terraform-provider-file/commit/d59cbcd61aba8d43de8201e1dea6d0aa8c530e2a))
- remove console log and change count property ([#39](https://github.com/rancher/terraform-provider-file/issues/39)) ([e9ac9a9](https://github.com/rancher/terraform-provider-file/commit/e9ac9a95c3e5a1abe6507ce9f517906a0310cab1))
- remove try ([#31](https://github.com/rancher/terraform-provider-file/issues/31)) ([6e7bc56](https://github.com/rancher/terraform-provider-file/commit/6e7bc56d5366baab8a2376cc687730aa5ee88ae4))
- remove unnecessary data ([#45](https://github.com/rancher/terraform-provider-file/issues/45)) ([f12f1c0](https://github.com/rancher/terraform-provider-file/commit/f12f1c05f50d492692ba8d7d2f8c7e4b7149e864))
- resolve client and protection flaws ([#113](https://github.com/rancher/terraform-provider-file/issues/113)) ([a839769](https://github.com/rancher/terraform-provider-file/commit/a839769d2aafd6217388358d0e8c2f229d5e2b44))
- resolve merge conflicts in backport ([#50](https://github.com/rancher/terraform-provider-file/issues/50)) ([b79b58c](https://github.com/rancher/terraform-provider-file/commit/b79b58c5d4e4d8ca1c1fcba467a290cca0172df9))
- restrict goreleaser generating rc releases ([#230](https://github.com/rancher/terraform-provider-file/issues/230)) ([#233](https://github.com/rancher/terraform-provider-file/issues/233)) ([43ab008](https://github.com/rancher/terraform-provider-file/commit/43ab008336f2bd397f8752b17cef8596596a1e50))
- set specific permissions on release workflow ([#55](https://github.com/rancher/terraform-provider-file/issues/55)) ([90d32af](https://github.com/rancher/terraform-provider-file/commit/90d32af4353b7c8f18fa5ef53efa4c601b8557b3))
- sort directory file info objects ([#209](https://github.com/rancher/terraform-provider-file/issues/209)) ([#212](https://github.com/rancher/terraform-provider-file/issues/212)) ([0772272](https://github.com/rancher/terraform-provider-file/commit/07722727ecdd0fff83afdb55d1a3a4d0bff758e1))
- tag the draft release for goreleaser ([#303](https://github.com/rancher/terraform-provider-file/issues/303)) ([#306](https://github.com/rancher/terraform-provider-file/issues/306)) ([ca7478d](https://github.com/rancher/terraform-provider-file/commit/ca7478d3c82a55239bc810fd8cb1ceb432f30c2d))
- tell release please not to skip the release ([#97](https://github.com/rancher/terraform-provider-file/issues/97)) ([3bb1331](https://github.com/rancher/terraform-provider-file/commit/3bb1331374fc2733745eb4e345f9778dff3fb552))
- temp file collisions ([#235](https://github.com/rancher/terraform-provider-file/issues/235)) ([#238](https://github.com/rancher/terraform-provider-file/issues/238)) ([2f47cb2](https://github.com/rancher/terraform-provider-file/commit/2f47cb2e08e2e6b1466ec20890a9fb6485cf1945))
- try setting permissions at job level ([#59](https://github.com/rancher/terraform-provider-file/issues/59)) ([aa51770](https://github.com/rancher/terraform-provider-file/commit/aa517700c1772c027df28ed603b8f9612093a1ee))
- typo in backport pr script ([#117](https://github.com/rancher/terraform-provider-file/issues/117)) ([02c56ea](https://github.com/rancher/terraform-provider-file/commit/02c56ea5ef8aa8a71eaa27a5cb581f2a8529d77e))
- update actions GitHub script and setup go ([#168](https://github.com/rancher/terraform-provider-file/issues/168)) ([4e9fa0c](https://github.com/rancher/terraform-provider-file/commit/4e9fa0cca9e496452c264dacbab1a4dcc47802ee))
- update nix ([#286](https://github.com/rancher/terraform-provider-file/issues/286)) ([#287](https://github.com/rancher/terraform-provider-file/issues/287)) ([03dfe32](https://github.com/rancher/terraform-provider-file/commit/03dfe3208cf6b987eb4a9d5a14e624d7ec358b22))
- update pull request template ([#22](https://github.com/rancher/terraform-provider-file/issues/22)) ([96b5e8c](https://github.com/rancher/terraform-provider-file/commit/96b5e8c36fafd31c67d29b99ec25662d42b02798))
- upgrade CI, improve file handling in client ([#263](https://github.com/rancher/terraform-provider-file/issues/263)) ([#266](https://github.com/rancher/terraform-provider-file/issues/266)) ([343a4aa](https://github.com/rancher/terraform-provider-file/commit/343a4aa1df3c0b38db82054a5fa22ece1b21db7b))
- use a different context ([#16](https://github.com/rancher/terraform-provider-file/issues/16)) ([55f8f9a](https://github.com/rancher/terraform-provider-file/commit/55f8f9aee6a515d0baeb23c76fe3719c8a4c8587))
- use API directly to query issues ([#37](https://github.com/rancher/terraform-provider-file/issues/37)) ([d63321b](https://github.com/rancher/terraform-provider-file/commit/d63321b3e3b4b533403a3fe2da39e897359fce99))
- Use more advanced release configuration ([#75](https://github.com/rancher/terraform-provider-file/issues/75)) ([5078fda](https://github.com/rancher/terraform-provider-file/commit/5078fdae03a05071796a46b3466f6ee1c6409a6d))
- use new path to attach sub issue ([#9](https://github.com/rancher/terraform-provider-file/issues/9)) ([814c480](https://github.com/rancher/terraform-provider-file/commit/814c480d602f25cdf7f4e14e27a8344d8a245e0b))
- use new search API and handle empty label ([#34](https://github.com/rancher/terraform-provider-file/issues/34)) ([c4dad54](https://github.com/rancher/terraform-provider-file/commit/c4dad54b852a60ec115f2309eaa4bb1c78751912))
- use rest request to get sub issues ([#33](https://github.com/rancher/terraform-provider-file/issues/33)) ([3cb32e0](https://github.com/rancher/terraform-provider-file/commit/3cb32e0d3da37d212979db230de39911a47fa3d4))
- use the API endpoint to attach the sub issue ([#11](https://github.com/rancher/terraform-provider-file/issues/11)) ([7aeb11c](https://github.com/rancher/terraform-provider-file/commit/7aeb11cd143e63a15971df2b4bf1f1b32d979b77))
- use the full payload issue ([#15](https://github.com/rancher/terraform-provider-file/issues/15)) ([7a2ebd9](https://github.com/rancher/terraform-provider-file/commit/7a2ebd955e0166cc4ca3ec285aa904989cc43948))
- use the proper variable name ([#18](https://github.com/rancher/terraform-provider-file/issues/18)) ([3d6c9eb](https://github.com/rancher/terraform-provider-file/commit/3d6c9eb5bbfd3dcbd66023ac16d02b5edf8df556))
- work around draft release ([#294](https://github.com/rancher/terraform-provider-file/issues/294)) ([#297](https://github.com/rancher/terraform-provider-file/issues/297)) ([ba77c80](https://github.com/rancher/terraform-provider-file/commit/ba77c80616ff58577720943b20305d88406300b9))

### Miscellaneous Chores

- release v1.0.0 ([b7eeb1b](https://github.com/rancher/terraform-provider-file/commit/b7eeb1b2d6620ab5d042c8a8c265b0e8bec1a16f))
- release v2.2.0 ([#226](https://github.com/rancher/terraform-provider-file/issues/226)) ([#229](https://github.com/rancher/terraform-provider-file/issues/229)) ([6b4623a](https://github.com/rancher/terraform-provider-file/commit/6b4623a6e0de5c8cca33ec72382f1ccd76c276f2))
- **release:** bumping version number ([#139](https://github.com/rancher/terraform-provider-file/issues/139)) ([6a43cc6](https://github.com/rancher/terraform-provider-file/commit/6a43cc60fce1a61af5fdff2066006b8357a852a0))

## [2.4.0](https://github.com/rancher/terraform-provider-file/compare/v2.4.0...v2.4.0) (2026-05-20)

### ⚠ BREAKING CHANGES

- Add local directory management ([#201](https://github.com/rancher/terraform-provider-file/issues/201)) (#204)

### Features

- add data sources and organize code ([#148](https://github.com/rancher/terraform-provider-file/issues/148)) ([b0b84c1](https://github.com/rancher/terraform-provider-file/commit/b0b84c140972cc32303c2ce588a16f3cf867525d))
- Add local directory management ([#201](https://github.com/rancher/terraform-provider-file/issues/201)) ([#204](https://github.com/rancher/terraform-provider-file/issues/204)) ([6a781ea](https://github.com/rancher/terraform-provider-file/commit/6a781ea7fd67723bbfd9ab99a2db38d59df734e8))
- add snapshot compression and decompression ([#159](https://github.com/rancher/terraform-provider-file/issues/159)) ([fc79fb6](https://github.com/rancher/terraform-provider-file/commit/fc79fb629148d5d3333ec053e0f80173d8c6146d))
- add snapshots ([#153](https://github.com/rancher/terraform-provider-file/issues/153)) ([42322ba](https://github.com/rancher/terraform-provider-file/commit/42322babc8324adf304c9466f6b1ba39517ca588))
- fix immutable release ([#268](https://github.com/rancher/terraform-provider-file/issues/268)) ([#274](https://github.com/rancher/terraform-provider-file/issues/274)) ([c3af611](https://github.com/rancher/terraform-provider-file/commit/c3af6113fb7e7ba5f1a9ff6baaccf49f34fde6d4))
- make file and snapshot contents sensitive ([#163](https://github.com/rancher/terraform-provider-file/issues/163)) ([f9beb35](https://github.com/rancher/terraform-provider-file/commit/f9beb35bca9dbd2dbf04098f64a7a18e84b1f627))
- update flake ([#183](https://github.com/rancher/terraform-provider-file/issues/183)) ([#186](https://github.com/rancher/terraform-provider-file/issues/186)) ([fd8bd23](https://github.com/rancher/terraform-provider-file/commit/fd8bd232cd0b20fca859fc3fe97c8e7494b08f72))

### Bug Fixes

- abstract OS file functions ([#6](https://github.com/rancher/terraform-provider-file/issues/6)) ([3ad0663](https://github.com/rancher/terraform-provider-file/commit/3ad0663037a4d1892a576f7181d5c9a8daaa36d8))
- add a new workflow for release candidates ([#93](https://github.com/rancher/terraform-provider-file/issues/93)) ([f50cbce](https://github.com/rancher/terraform-provider-file/commit/f50cbceeeeeb177fc4504bb5a639a042e5b09258))
- add automation to generate sub issues ([#7](https://github.com/rancher/terraform-provider-file/issues/7)) ([5f092ac](https://github.com/rancher/terraform-provider-file/commit/5f092ac3528b11da66e52ebaa05783f7d4967544))
- add back port pr ([#27](https://github.com/rancher/terraform-provider-file/issues/27)) ([f11e0f2](https://github.com/rancher/terraform-provider-file/commit/f11e0f2d0f56e583315447695c15c4159893a134))
- add checkout action before release please ([#101](https://github.com/rancher/terraform-provider-file/issues/101)) ([eb61848](https://github.com/rancher/terraform-provider-file/commit/eb6184873ccfda7367f605bbe2fbc5b032990e38))
- add console line converting object to string ([#42](https://github.com/rancher/terraform-provider-file/issues/42)) ([91ed4c1](https://github.com/rancher/terraform-provider-file/commit/91ed4c1e6d92d90b46ead078b1a775ad311ee602))
- add console line to see context ([#13](https://github.com/rancher/terraform-provider-file/issues/13)) ([b22c62a](https://github.com/rancher/terraform-provider-file/commit/b22c62a00d0ebb2292a36f3b49b58e71732b86e7))
- add console log to check context ([#38](https://github.com/rancher/terraform-provider-file/issues/38)) ([f7af5f9](https://github.com/rancher/terraform-provider-file/commit/f7af5f97cdff11919a361467df7d00e273a866c5))
- add manual backport workflow ([#128](https://github.com/rancher/terraform-provider-file/issues/128)) ([c57fe6a](https://github.com/rancher/terraform-provider-file/commit/c57fe6af0289d48f88984127897ad84327beff61))
- add release secrets from vault ([#2](https://github.com/rancher/terraform-provider-file/issues/2)) ([e5ffcc1](https://github.com/rancher/terraform-provider-file/commit/e5ffcc11a56d3b4d38fdbed0ecdb02edc587e7af))
- add team members individually to issue ([#40](https://github.com/rancher/terraform-provider-file/issues/40)) ([da1738b](https://github.com/rancher/terraform-provider-file/commit/da1738bbb0598cf3102709f1c24465cb1e9b5bc1))
- add write access to the actions permission ([#63](https://github.com/rancher/terraform-provider-file/issues/63)) ([c4c615a](https://github.com/rancher/terraform-provider-file/commit/c4c615ade0197f44adaaaac138b06f96e464d206))
- assign users to main pr ([#25](https://github.com/rancher/terraform-provider-file/issues/25)) ([ade5add](https://github.com/rancher/terraform-provider-file/commit/ade5addd2bc38b9694aa1a873cea1db8305d8245))
- backport [#263](https://github.com/rancher/terraform-provider-file/issues/263), update, and format ([#277](https://github.com/rancher/terraform-provider-file/issues/277)) ([2dfdb32](https://github.com/rancher/terraform-provider-file/commit/2dfdb32474a870fcf230a8df734ad1c72d87fce0))
- backport PR need individual assignees ([#88](https://github.com/rancher/terraform-provider-file/issues/88)) ([66b964f](https://github.com/rancher/terraform-provider-file/commit/66b964f45ca543816423bdc41cc0d0bee73ccd58))
- bump action dependencies ([0533008](https://github.com/rancher/terraform-provider-file/commit/0533008f61d18a96f9107221c4df260280919a70))
- bump dependency from 8 to 27 in tools ([#29](https://github.com/rancher/terraform-provider-file/issues/29)) ([5e205de](https://github.com/rancher/terraform-provider-file/commit/5e205dec0c11fe197d6b23c260f34117587f317e))
- bump github.com/ulikunitz/xz from 0.5.10 to 0.5.14 in /test ([#126](https://github.com/rancher/terraform-provider-file/issues/126)) ([451a101](https://github.com/rancher/terraform-provider-file/commit/451a101355a87068280b1358e077b660a5d3cac7))
- Change how we detect release please status ([#289](https://github.com/rancher/terraform-provider-file/issues/289)) ([#290](https://github.com/rancher/terraform-provider-file/issues/290)) ([56f1a01](https://github.com/rancher/terraform-provider-file/commit/56f1a01dd48718c5f084308a801b811e95272a1b))
- correct sub issue address ([#47](https://github.com/rancher/terraform-provider-file/issues/47)) ([5c22091](https://github.com/rancher/terraform-provider-file/commit/5c220916e472616dbe55604c06b158428cdb0ede))
- correct the rc calculation ([#121](https://github.com/rancher/terraform-provider-file/issues/121)) ([e3164d8](https://github.com/rancher/terraform-provider-file/commit/e3164d8a78a228ef331e9dca8bc93e89c5a189ed))
- create a new array to save labels ([#36](https://github.com/rancher/terraform-provider-file/issues/36)) ([a9b314e](https://github.com/rancher/terraform-provider-file/commit/a9b314efd486e03d35dcf32a30f65d07ea1289dd))
- create issue when a pull request hits main ([#20](https://github.com/rancher/terraform-provider-file/issues/20)) ([241b72e](https://github.com/rancher/terraform-provider-file/commit/241b72e742810a3eecb26d0a8620c83e79686901))
- fix release and release candidate race ([#221](https://github.com/rancher/terraform-provider-file/issues/221)) ([#224](https://github.com/rancher/terraform-provider-file/issues/224)) ([5e03c25](https://github.com/rancher/terraform-provider-file/commit/5e03c25da8e9e3c20ceb5f678f81bc4a9d97fe65))
- flipped conditional ([#291](https://github.com/rancher/terraform-provider-file/issues/291)) ([#292](https://github.com/rancher/terraform-provider-file/issues/292)) ([0e7a471](https://github.com/rancher/terraform-provider-file/commit/0e7a471667610f4d4343113daa2cc68cbe45aa34))
- general workflow improvements ([#80](https://github.com/rancher/terraform-provider-file/issues/80)) ([b8de47c](https://github.com/rancher/terraform-provider-file/commit/b8de47c589a5ffba34cdb8da0e7841d76a5047a5))
- get version properly ([#109](https://github.com/rancher/terraform-provider-file/issues/109)) ([5fd4d8d](https://github.com/rancher/terraform-provider-file/commit/5fd4d8d555ea5a73219e6c91f91242979d5aef73))
- give issue write permissions ([#21](https://github.com/rancher/terraform-provider-file/issues/21)) ([6c10090](https://github.com/rancher/terraform-provider-file/commit/6c1009008dd1bf0539d2ac6d9340cc608de25054))
- goreleaser tag race condition ([#188](https://github.com/rancher/terraform-provider-file/issues/188)) ([#191](https://github.com/rancher/terraform-provider-file/issues/191)) ([9a652a5](https://github.com/rancher/terraform-provider-file/commit/9a652a5d22f7e5019f691b3b436e784318050c58))
- hard code the owner and repo name ([#132](https://github.com/rancher/terraform-provider-file/issues/132)) ([a92bd56](https://github.com/rancher/terraform-provider-file/commit/a92bd56465062720741e8b49ea5f5eeb7c7bf78f))
- improve release please configuration ([#84](https://github.com/rancher/terraform-provider-file/issues/84)) ([368f3fb](https://github.com/rancher/terraform-provider-file/commit/368f3fbb449be6b932401ea5f2bec94b9911fd0a))
- install nix ([#298](https://github.com/rancher/terraform-provider-file/issues/298)) ([#301](https://github.com/rancher/terraform-provider-file/issues/301)) ([5ce7f8d](https://github.com/rancher/terraform-provider-file/commit/5ce7f8da2a44923bce593ec3c088472f449d3a72))
- manually generate release candidate tag ([#105](https://github.com/rancher/terraform-provider-file/issues/105)) ([5d83b0d](https://github.com/rancher/terraform-provider-file/commit/5d83b0d27a275566b56f4819d174c2a89b574c32))
- move release please to release branches ([#4](https://github.com/rancher/terraform-provider-file/issues/4)) ([31c5a03](https://github.com/rancher/terraform-provider-file/commit/31c5a03e8f476f3e73215ff4c732e72d185c68d4))
- only pull credentials after the release ([#68](https://github.com/rancher/terraform-provider-file/issues/68)) ([7afdc3d](https://github.com/rancher/terraform-provider-file/commit/7afdc3da8290ab07e3aa444dcd6f0645410b9476))
- publish manual releases properly ([#281](https://github.com/rancher/terraform-provider-file/issues/281)) ([#284](https://github.com/rancher/terraform-provider-file/issues/284)) ([10ca7ba](https://github.com/rancher/terraform-provider-file/commit/10ca7ba98b466cb1ff7670195fba9b0f87d28599))
- release draft only ([#280](https://github.com/rancher/terraform-provider-file/issues/280)) ([257ab79](https://github.com/rancher/terraform-provider-file/commit/257ab79fe2b212a3429fa010715c932302f5e81e))
- remove all to prevent missing file errors ([#216](https://github.com/rancher/terraform-provider-file/issues/216)) ([#219](https://github.com/rancher/terraform-provider-file/issues/219)) ([565e883](https://github.com/rancher/terraform-provider-file/commit/565e88370bb1ab36445f2be7c9a885d582c641ae))
- remove backport info from pr template ([#35](https://github.com/rancher/terraform-provider-file/issues/35)) ([147a1e4](https://github.com/rancher/terraform-provider-file/commit/147a1e4509e08aefc75054cd90d88caf53e10cc9))
- remove console line ([#41](https://github.com/rancher/terraform-provider-file/issues/41)) ([d59cbcd](https://github.com/rancher/terraform-provider-file/commit/d59cbcd61aba8d43de8201e1dea6d0aa8c530e2a))
- remove console log and change count property ([#39](https://github.com/rancher/terraform-provider-file/issues/39)) ([e9ac9a9](https://github.com/rancher/terraform-provider-file/commit/e9ac9a95c3e5a1abe6507ce9f517906a0310cab1))
- remove try ([#31](https://github.com/rancher/terraform-provider-file/issues/31)) ([6e7bc56](https://github.com/rancher/terraform-provider-file/commit/6e7bc56d5366baab8a2376cc687730aa5ee88ae4))
- remove unnecessary data ([#45](https://github.com/rancher/terraform-provider-file/issues/45)) ([f12f1c0](https://github.com/rancher/terraform-provider-file/commit/f12f1c05f50d492692ba8d7d2f8c7e4b7149e864))
- resolve client and protection flaws ([#113](https://github.com/rancher/terraform-provider-file/issues/113)) ([a839769](https://github.com/rancher/terraform-provider-file/commit/a839769d2aafd6217388358d0e8c2f229d5e2b44))
- resolve merge conflicts in backport ([#50](https://github.com/rancher/terraform-provider-file/issues/50)) ([b79b58c](https://github.com/rancher/terraform-provider-file/commit/b79b58c5d4e4d8ca1c1fcba467a290cca0172df9))
- restrict goreleaser generating rc releases ([#230](https://github.com/rancher/terraform-provider-file/issues/230)) ([#233](https://github.com/rancher/terraform-provider-file/issues/233)) ([43ab008](https://github.com/rancher/terraform-provider-file/commit/43ab008336f2bd397f8752b17cef8596596a1e50))
- set specific permissions on release workflow ([#55](https://github.com/rancher/terraform-provider-file/issues/55)) ([90d32af](https://github.com/rancher/terraform-provider-file/commit/90d32af4353b7c8f18fa5ef53efa4c601b8557b3))
- sort directory file info objects ([#209](https://github.com/rancher/terraform-provider-file/issues/209)) ([#212](https://github.com/rancher/terraform-provider-file/issues/212)) ([0772272](https://github.com/rancher/terraform-provider-file/commit/07722727ecdd0fff83afdb55d1a3a4d0bff758e1))
- tell release please not to skip the release ([#97](https://github.com/rancher/terraform-provider-file/issues/97)) ([3bb1331](https://github.com/rancher/terraform-provider-file/commit/3bb1331374fc2733745eb4e345f9778dff3fb552))
- temp file collisions ([#235](https://github.com/rancher/terraform-provider-file/issues/235)) ([#238](https://github.com/rancher/terraform-provider-file/issues/238)) ([2f47cb2](https://github.com/rancher/terraform-provider-file/commit/2f47cb2e08e2e6b1466ec20890a9fb6485cf1945))
- try setting permissions at job level ([#59](https://github.com/rancher/terraform-provider-file/issues/59)) ([aa51770](https://github.com/rancher/terraform-provider-file/commit/aa517700c1772c027df28ed603b8f9612093a1ee))
- typo in backport pr script ([#117](https://github.com/rancher/terraform-provider-file/issues/117)) ([02c56ea](https://github.com/rancher/terraform-provider-file/commit/02c56ea5ef8aa8a71eaa27a5cb581f2a8529d77e))
- update actions GitHub script and setup go ([#168](https://github.com/rancher/terraform-provider-file/issues/168)) ([4e9fa0c](https://github.com/rancher/terraform-provider-file/commit/4e9fa0cca9e496452c264dacbab1a4dcc47802ee))
- update nix ([#286](https://github.com/rancher/terraform-provider-file/issues/286)) ([#287](https://github.com/rancher/terraform-provider-file/issues/287)) ([03dfe32](https://github.com/rancher/terraform-provider-file/commit/03dfe3208cf6b987eb4a9d5a14e624d7ec358b22))
- update pull request template ([#22](https://github.com/rancher/terraform-provider-file/issues/22)) ([96b5e8c](https://github.com/rancher/terraform-provider-file/commit/96b5e8c36fafd31c67d29b99ec25662d42b02798))
- upgrade CI, improve file handling in client ([#263](https://github.com/rancher/terraform-provider-file/issues/263)) ([#266](https://github.com/rancher/terraform-provider-file/issues/266)) ([343a4aa](https://github.com/rancher/terraform-provider-file/commit/343a4aa1df3c0b38db82054a5fa22ece1b21db7b))
- use a different context ([#16](https://github.com/rancher/terraform-provider-file/issues/16)) ([55f8f9a](https://github.com/rancher/terraform-provider-file/commit/55f8f9aee6a515d0baeb23c76fe3719c8a4c8587))
- use API directly to query issues ([#37](https://github.com/rancher/terraform-provider-file/issues/37)) ([d63321b](https://github.com/rancher/terraform-provider-file/commit/d63321b3e3b4b533403a3fe2da39e897359fce99))
- Use more advanced release configuration ([#75](https://github.com/rancher/terraform-provider-file/issues/75)) ([5078fda](https://github.com/rancher/terraform-provider-file/commit/5078fdae03a05071796a46b3466f6ee1c6409a6d))
- use new path to attach sub issue ([#9](https://github.com/rancher/terraform-provider-file/issues/9)) ([814c480](https://github.com/rancher/terraform-provider-file/commit/814c480d602f25cdf7f4e14e27a8344d8a245e0b))
- use new search API and handle empty label ([#34](https://github.com/rancher/terraform-provider-file/issues/34)) ([c4dad54](https://github.com/rancher/terraform-provider-file/commit/c4dad54b852a60ec115f2309eaa4bb1c78751912))
- use rest request to get sub issues ([#33](https://github.com/rancher/terraform-provider-file/issues/33)) ([3cb32e0](https://github.com/rancher/terraform-provider-file/commit/3cb32e0d3da37d212979db230de39911a47fa3d4))
- use the API endpoint to attach the sub issue ([#11](https://github.com/rancher/terraform-provider-file/issues/11)) ([7aeb11c](https://github.com/rancher/terraform-provider-file/commit/7aeb11cd143e63a15971df2b4bf1f1b32d979b77))
- use the full payload issue ([#15](https://github.com/rancher/terraform-provider-file/issues/15)) ([7a2ebd9](https://github.com/rancher/terraform-provider-file/commit/7a2ebd955e0166cc4ca3ec285aa904989cc43948))
- use the proper variable name ([#18](https://github.com/rancher/terraform-provider-file/issues/18)) ([3d6c9eb](https://github.com/rancher/terraform-provider-file/commit/3d6c9eb5bbfd3dcbd66023ac16d02b5edf8df556))
- work around draft release ([#294](https://github.com/rancher/terraform-provider-file/issues/294)) ([#297](https://github.com/rancher/terraform-provider-file/issues/297)) ([ba77c80](https://github.com/rancher/terraform-provider-file/commit/ba77c80616ff58577720943b20305d88406300b9))

### Miscellaneous Chores

- release v1.0.0 ([b7eeb1b](https://github.com/rancher/terraform-provider-file/commit/b7eeb1b2d6620ab5d042c8a8c265b0e8bec1a16f))
- release v2.2.0 ([#226](https://github.com/rancher/terraform-provider-file/issues/226)) ([#229](https://github.com/rancher/terraform-provider-file/issues/229)) ([6b4623a](https://github.com/rancher/terraform-provider-file/commit/6b4623a6e0de5c8cca33ec72382f1ccd76c276f2))
- **release:** bumping version number ([#139](https://github.com/rancher/terraform-provider-file/issues/139)) ([6a43cc6](https://github.com/rancher/terraform-provider-file/commit/6a43cc60fce1a61af5fdff2066006b8357a852a0))

## [2.4.0](https://github.com/rancher/terraform-provider-file/compare/v2.4.0...v2.4.0) (2026-05-20)

### ⚠ BREAKING CHANGES

- Add local directory management ([#201](https://github.com/rancher/terraform-provider-file/issues/201)) (#204)

### Features

- add data sources and organize code ([#148](https://github.com/rancher/terraform-provider-file/issues/148)) ([b0b84c1](https://github.com/rancher/terraform-provider-file/commit/b0b84c140972cc32303c2ce588a16f3cf867525d))
- Add local directory management ([#201](https://github.com/rancher/terraform-provider-file/issues/201)) ([#204](https://github.com/rancher/terraform-provider-file/issues/204)) ([6a781ea](https://github.com/rancher/terraform-provider-file/commit/6a781ea7fd67723bbfd9ab99a2db38d59df734e8))
- add snapshot compression and decompression ([#159](https://github.com/rancher/terraform-provider-file/issues/159)) ([fc79fb6](https://github.com/rancher/terraform-provider-file/commit/fc79fb629148d5d3333ec053e0f80173d8c6146d))
- add snapshots ([#153](https://github.com/rancher/terraform-provider-file/issues/153)) ([42322ba](https://github.com/rancher/terraform-provider-file/commit/42322babc8324adf304c9466f6b1ba39517ca588))
- fix immutable release ([#268](https://github.com/rancher/terraform-provider-file/issues/268)) ([#274](https://github.com/rancher/terraform-provider-file/issues/274)) ([c3af611](https://github.com/rancher/terraform-provider-file/commit/c3af6113fb7e7ba5f1a9ff6baaccf49f34fde6d4))
- make file and snapshot contents sensitive ([#163](https://github.com/rancher/terraform-provider-file/issues/163)) ([f9beb35](https://github.com/rancher/terraform-provider-file/commit/f9beb35bca9dbd2dbf04098f64a7a18e84b1f627))
- update flake ([#183](https://github.com/rancher/terraform-provider-file/issues/183)) ([#186](https://github.com/rancher/terraform-provider-file/issues/186)) ([fd8bd23](https://github.com/rancher/terraform-provider-file/commit/fd8bd232cd0b20fca859fc3fe97c8e7494b08f72))

### Bug Fixes

- abstract OS file functions ([#6](https://github.com/rancher/terraform-provider-file/issues/6)) ([3ad0663](https://github.com/rancher/terraform-provider-file/commit/3ad0663037a4d1892a576f7181d5c9a8daaa36d8))
- add a new workflow for release candidates ([#93](https://github.com/rancher/terraform-provider-file/issues/93)) ([f50cbce](https://github.com/rancher/terraform-provider-file/commit/f50cbceeeeeb177fc4504bb5a639a042e5b09258))
- add automation to generate sub issues ([#7](https://github.com/rancher/terraform-provider-file/issues/7)) ([5f092ac](https://github.com/rancher/terraform-provider-file/commit/5f092ac3528b11da66e52ebaa05783f7d4967544))
- add back port pr ([#27](https://github.com/rancher/terraform-provider-file/issues/27)) ([f11e0f2](https://github.com/rancher/terraform-provider-file/commit/f11e0f2d0f56e583315447695c15c4159893a134))
- add checkout action before release please ([#101](https://github.com/rancher/terraform-provider-file/issues/101)) ([eb61848](https://github.com/rancher/terraform-provider-file/commit/eb6184873ccfda7367f605bbe2fbc5b032990e38))
- add console line converting object to string ([#42](https://github.com/rancher/terraform-provider-file/issues/42)) ([91ed4c1](https://github.com/rancher/terraform-provider-file/commit/91ed4c1e6d92d90b46ead078b1a775ad311ee602))
- add console line to see context ([#13](https://github.com/rancher/terraform-provider-file/issues/13)) ([b22c62a](https://github.com/rancher/terraform-provider-file/commit/b22c62a00d0ebb2292a36f3b49b58e71732b86e7))
- add console log to check context ([#38](https://github.com/rancher/terraform-provider-file/issues/38)) ([f7af5f9](https://github.com/rancher/terraform-provider-file/commit/f7af5f97cdff11919a361467df7d00e273a866c5))
- add manual backport workflow ([#128](https://github.com/rancher/terraform-provider-file/issues/128)) ([c57fe6a](https://github.com/rancher/terraform-provider-file/commit/c57fe6af0289d48f88984127897ad84327beff61))
- add release secrets from vault ([#2](https://github.com/rancher/terraform-provider-file/issues/2)) ([e5ffcc1](https://github.com/rancher/terraform-provider-file/commit/e5ffcc11a56d3b4d38fdbed0ecdb02edc587e7af))
- add team members individually to issue ([#40](https://github.com/rancher/terraform-provider-file/issues/40)) ([da1738b](https://github.com/rancher/terraform-provider-file/commit/da1738bbb0598cf3102709f1c24465cb1e9b5bc1))
- add write access to the actions permission ([#63](https://github.com/rancher/terraform-provider-file/issues/63)) ([c4c615a](https://github.com/rancher/terraform-provider-file/commit/c4c615ade0197f44adaaaac138b06f96e464d206))
- assign users to main pr ([#25](https://github.com/rancher/terraform-provider-file/issues/25)) ([ade5add](https://github.com/rancher/terraform-provider-file/commit/ade5addd2bc38b9694aa1a873cea1db8305d8245))
- backport [#263](https://github.com/rancher/terraform-provider-file/issues/263), update, and format ([#277](https://github.com/rancher/terraform-provider-file/issues/277)) ([2dfdb32](https://github.com/rancher/terraform-provider-file/commit/2dfdb32474a870fcf230a8df734ad1c72d87fce0))
- backport PR need individual assignees ([#88](https://github.com/rancher/terraform-provider-file/issues/88)) ([66b964f](https://github.com/rancher/terraform-provider-file/commit/66b964f45ca543816423bdc41cc0d0bee73ccd58))
- bump action dependencies ([0533008](https://github.com/rancher/terraform-provider-file/commit/0533008f61d18a96f9107221c4df260280919a70))
- bump dependency from 8 to 27 in tools ([#29](https://github.com/rancher/terraform-provider-file/issues/29)) ([5e205de](https://github.com/rancher/terraform-provider-file/commit/5e205dec0c11fe197d6b23c260f34117587f317e))
- bump github.com/ulikunitz/xz from 0.5.10 to 0.5.14 in /test ([#126](https://github.com/rancher/terraform-provider-file/issues/126)) ([451a101](https://github.com/rancher/terraform-provider-file/commit/451a101355a87068280b1358e077b660a5d3cac7))
- Change how we detect release please status ([#289](https://github.com/rancher/terraform-provider-file/issues/289)) ([#290](https://github.com/rancher/terraform-provider-file/issues/290)) ([56f1a01](https://github.com/rancher/terraform-provider-file/commit/56f1a01dd48718c5f084308a801b811e95272a1b))
- correct sub issue address ([#47](https://github.com/rancher/terraform-provider-file/issues/47)) ([5c22091](https://github.com/rancher/terraform-provider-file/commit/5c220916e472616dbe55604c06b158428cdb0ede))
- correct the rc calculation ([#121](https://github.com/rancher/terraform-provider-file/issues/121)) ([e3164d8](https://github.com/rancher/terraform-provider-file/commit/e3164d8a78a228ef331e9dca8bc93e89c5a189ed))
- create a new array to save labels ([#36](https://github.com/rancher/terraform-provider-file/issues/36)) ([a9b314e](https://github.com/rancher/terraform-provider-file/commit/a9b314efd486e03d35dcf32a30f65d07ea1289dd))
- create issue when a pull request hits main ([#20](https://github.com/rancher/terraform-provider-file/issues/20)) ([241b72e](https://github.com/rancher/terraform-provider-file/commit/241b72e742810a3eecb26d0a8620c83e79686901))
- fix release and release candidate race ([#221](https://github.com/rancher/terraform-provider-file/issues/221)) ([#224](https://github.com/rancher/terraform-provider-file/issues/224)) ([5e03c25](https://github.com/rancher/terraform-provider-file/commit/5e03c25da8e9e3c20ceb5f678f81bc4a9d97fe65))
- flipped conditional ([#291](https://github.com/rancher/terraform-provider-file/issues/291)) ([#292](https://github.com/rancher/terraform-provider-file/issues/292)) ([0e7a471](https://github.com/rancher/terraform-provider-file/commit/0e7a471667610f4d4343113daa2cc68cbe45aa34))
- general workflow improvements ([#80](https://github.com/rancher/terraform-provider-file/issues/80)) ([b8de47c](https://github.com/rancher/terraform-provider-file/commit/b8de47c589a5ffba34cdb8da0e7841d76a5047a5))
- get version properly ([#109](https://github.com/rancher/terraform-provider-file/issues/109)) ([5fd4d8d](https://github.com/rancher/terraform-provider-file/commit/5fd4d8d555ea5a73219e6c91f91242979d5aef73))
- give issue write permissions ([#21](https://github.com/rancher/terraform-provider-file/issues/21)) ([6c10090](https://github.com/rancher/terraform-provider-file/commit/6c1009008dd1bf0539d2ac6d9340cc608de25054))
- goreleaser tag race condition ([#188](https://github.com/rancher/terraform-provider-file/issues/188)) ([#191](https://github.com/rancher/terraform-provider-file/issues/191)) ([9a652a5](https://github.com/rancher/terraform-provider-file/commit/9a652a5d22f7e5019f691b3b436e784318050c58))
- hard code the owner and repo name ([#132](https://github.com/rancher/terraform-provider-file/issues/132)) ([a92bd56](https://github.com/rancher/terraform-provider-file/commit/a92bd56465062720741e8b49ea5f5eeb7c7bf78f))
- improve release please configuration ([#84](https://github.com/rancher/terraform-provider-file/issues/84)) ([368f3fb](https://github.com/rancher/terraform-provider-file/commit/368f3fbb449be6b932401ea5f2bec94b9911fd0a))
- manually generate release candidate tag ([#105](https://github.com/rancher/terraform-provider-file/issues/105)) ([5d83b0d](https://github.com/rancher/terraform-provider-file/commit/5d83b0d27a275566b56f4819d174c2a89b574c32))
- move release please to release branches ([#4](https://github.com/rancher/terraform-provider-file/issues/4)) ([31c5a03](https://github.com/rancher/terraform-provider-file/commit/31c5a03e8f476f3e73215ff4c732e72d185c68d4))
- only pull credentials after the release ([#68](https://github.com/rancher/terraform-provider-file/issues/68)) ([7afdc3d](https://github.com/rancher/terraform-provider-file/commit/7afdc3da8290ab07e3aa444dcd6f0645410b9476))
- publish manual releases properly ([#281](https://github.com/rancher/terraform-provider-file/issues/281)) ([#284](https://github.com/rancher/terraform-provider-file/issues/284)) ([10ca7ba](https://github.com/rancher/terraform-provider-file/commit/10ca7ba98b466cb1ff7670195fba9b0f87d28599))
- release draft only ([#280](https://github.com/rancher/terraform-provider-file/issues/280)) ([257ab79](https://github.com/rancher/terraform-provider-file/commit/257ab79fe2b212a3429fa010715c932302f5e81e))
- remove all to prevent missing file errors ([#216](https://github.com/rancher/terraform-provider-file/issues/216)) ([#219](https://github.com/rancher/terraform-provider-file/issues/219)) ([565e883](https://github.com/rancher/terraform-provider-file/commit/565e88370bb1ab36445f2be7c9a885d582c641ae))
- remove backport info from pr template ([#35](https://github.com/rancher/terraform-provider-file/issues/35)) ([147a1e4](https://github.com/rancher/terraform-provider-file/commit/147a1e4509e08aefc75054cd90d88caf53e10cc9))
- remove console line ([#41](https://github.com/rancher/terraform-provider-file/issues/41)) ([d59cbcd](https://github.com/rancher/terraform-provider-file/commit/d59cbcd61aba8d43de8201e1dea6d0aa8c530e2a))
- remove console log and change count property ([#39](https://github.com/rancher/terraform-provider-file/issues/39)) ([e9ac9a9](https://github.com/rancher/terraform-provider-file/commit/e9ac9a95c3e5a1abe6507ce9f517906a0310cab1))
- remove try ([#31](https://github.com/rancher/terraform-provider-file/issues/31)) ([6e7bc56](https://github.com/rancher/terraform-provider-file/commit/6e7bc56d5366baab8a2376cc687730aa5ee88ae4))
- remove unnecessary data ([#45](https://github.com/rancher/terraform-provider-file/issues/45)) ([f12f1c0](https://github.com/rancher/terraform-provider-file/commit/f12f1c05f50d492692ba8d7d2f8c7e4b7149e864))
- resolve client and protection flaws ([#113](https://github.com/rancher/terraform-provider-file/issues/113)) ([a839769](https://github.com/rancher/terraform-provider-file/commit/a839769d2aafd6217388358d0e8c2f229d5e2b44))
- resolve merge conflicts in backport ([#50](https://github.com/rancher/terraform-provider-file/issues/50)) ([b79b58c](https://github.com/rancher/terraform-provider-file/commit/b79b58c5d4e4d8ca1c1fcba467a290cca0172df9))
- restrict goreleaser generating rc releases ([#230](https://github.com/rancher/terraform-provider-file/issues/230)) ([#233](https://github.com/rancher/terraform-provider-file/issues/233)) ([43ab008](https://github.com/rancher/terraform-provider-file/commit/43ab008336f2bd397f8752b17cef8596596a1e50))
- set specific permissions on release workflow ([#55](https://github.com/rancher/terraform-provider-file/issues/55)) ([90d32af](https://github.com/rancher/terraform-provider-file/commit/90d32af4353b7c8f18fa5ef53efa4c601b8557b3))
- sort directory file info objects ([#209](https://github.com/rancher/terraform-provider-file/issues/209)) ([#212](https://github.com/rancher/terraform-provider-file/issues/212)) ([0772272](https://github.com/rancher/terraform-provider-file/commit/07722727ecdd0fff83afdb55d1a3a4d0bff758e1))
- tell release please not to skip the release ([#97](https://github.com/rancher/terraform-provider-file/issues/97)) ([3bb1331](https://github.com/rancher/terraform-provider-file/commit/3bb1331374fc2733745eb4e345f9778dff3fb552))
- temp file collisions ([#235](https://github.com/rancher/terraform-provider-file/issues/235)) ([#238](https://github.com/rancher/terraform-provider-file/issues/238)) ([2f47cb2](https://github.com/rancher/terraform-provider-file/commit/2f47cb2e08e2e6b1466ec20890a9fb6485cf1945))
- try setting permissions at job level ([#59](https://github.com/rancher/terraform-provider-file/issues/59)) ([aa51770](https://github.com/rancher/terraform-provider-file/commit/aa517700c1772c027df28ed603b8f9612093a1ee))
- typo in backport pr script ([#117](https://github.com/rancher/terraform-provider-file/issues/117)) ([02c56ea](https://github.com/rancher/terraform-provider-file/commit/02c56ea5ef8aa8a71eaa27a5cb581f2a8529d77e))
- update actions GitHub script and setup go ([#168](https://github.com/rancher/terraform-provider-file/issues/168)) ([4e9fa0c](https://github.com/rancher/terraform-provider-file/commit/4e9fa0cca9e496452c264dacbab1a4dcc47802ee))
- update nix ([#286](https://github.com/rancher/terraform-provider-file/issues/286)) ([#287](https://github.com/rancher/terraform-provider-file/issues/287)) ([03dfe32](https://github.com/rancher/terraform-provider-file/commit/03dfe3208cf6b987eb4a9d5a14e624d7ec358b22))
- update pull request template ([#22](https://github.com/rancher/terraform-provider-file/issues/22)) ([96b5e8c](https://github.com/rancher/terraform-provider-file/commit/96b5e8c36fafd31c67d29b99ec25662d42b02798))
- upgrade CI, improve file handling in client ([#263](https://github.com/rancher/terraform-provider-file/issues/263)) ([#266](https://github.com/rancher/terraform-provider-file/issues/266)) ([343a4aa](https://github.com/rancher/terraform-provider-file/commit/343a4aa1df3c0b38db82054a5fa22ece1b21db7b))
- use a different context ([#16](https://github.com/rancher/terraform-provider-file/issues/16)) ([55f8f9a](https://github.com/rancher/terraform-provider-file/commit/55f8f9aee6a515d0baeb23c76fe3719c8a4c8587))
- use API directly to query issues ([#37](https://github.com/rancher/terraform-provider-file/issues/37)) ([d63321b](https://github.com/rancher/terraform-provider-file/commit/d63321b3e3b4b533403a3fe2da39e897359fce99))
- Use more advanced release configuration ([#75](https://github.com/rancher/terraform-provider-file/issues/75)) ([5078fda](https://github.com/rancher/terraform-provider-file/commit/5078fdae03a05071796a46b3466f6ee1c6409a6d))
- use new path to attach sub issue ([#9](https://github.com/rancher/terraform-provider-file/issues/9)) ([814c480](https://github.com/rancher/terraform-provider-file/commit/814c480d602f25cdf7f4e14e27a8344d8a245e0b))
- use new search API and handle empty label ([#34](https://github.com/rancher/terraform-provider-file/issues/34)) ([c4dad54](https://github.com/rancher/terraform-provider-file/commit/c4dad54b852a60ec115f2309eaa4bb1c78751912))
- use rest request to get sub issues ([#33](https://github.com/rancher/terraform-provider-file/issues/33)) ([3cb32e0](https://github.com/rancher/terraform-provider-file/commit/3cb32e0d3da37d212979db230de39911a47fa3d4))
- use the API endpoint to attach the sub issue ([#11](https://github.com/rancher/terraform-provider-file/issues/11)) ([7aeb11c](https://github.com/rancher/terraform-provider-file/commit/7aeb11cd143e63a15971df2b4bf1f1b32d979b77))
- use the full payload issue ([#15](https://github.com/rancher/terraform-provider-file/issues/15)) ([7a2ebd9](https://github.com/rancher/terraform-provider-file/commit/7a2ebd955e0166cc4ca3ec285aa904989cc43948))
- use the proper variable name ([#18](https://github.com/rancher/terraform-provider-file/issues/18)) ([3d6c9eb](https://github.com/rancher/terraform-provider-file/commit/3d6c9eb5bbfd3dcbd66023ac16d02b5edf8df556))
- work around draft release ([#294](https://github.com/rancher/terraform-provider-file/issues/294)) ([#297](https://github.com/rancher/terraform-provider-file/issues/297)) ([ba77c80](https://github.com/rancher/terraform-provider-file/commit/ba77c80616ff58577720943b20305d88406300b9))

### Miscellaneous Chores

- release v1.0.0 ([b7eeb1b](https://github.com/rancher/terraform-provider-file/commit/b7eeb1b2d6620ab5d042c8a8c265b0e8bec1a16f))
- release v2.2.0 ([#226](https://github.com/rancher/terraform-provider-file/issues/226)) ([#229](https://github.com/rancher/terraform-provider-file/issues/229)) ([6b4623a](https://github.com/rancher/terraform-provider-file/commit/6b4623a6e0de5c8cca33ec72382f1ccd76c276f2))
- **release:** bumping version number ([#139](https://github.com/rancher/terraform-provider-file/issues/139)) ([6a43cc6](https://github.com/rancher/terraform-provider-file/commit/6a43cc60fce1a61af5fdff2066006b8357a852a0))

## [2.4.0](https://github.com/rancher/terraform-provider-file/compare/v2.4.0...v2.4.0) (2026-05-19)

### ⚠ BREAKING CHANGES

- Add local directory management ([#201](https://github.com/rancher/terraform-provider-file/issues/201)) (#204)

### Features

- add data sources and organize code ([#148](https://github.com/rancher/terraform-provider-file/issues/148)) ([b0b84c1](https://github.com/rancher/terraform-provider-file/commit/b0b84c140972cc32303c2ce588a16f3cf867525d))
- Add local directory management ([#201](https://github.com/rancher/terraform-provider-file/issues/201)) ([#204](https://github.com/rancher/terraform-provider-file/issues/204)) ([6a781ea](https://github.com/rancher/terraform-provider-file/commit/6a781ea7fd67723bbfd9ab99a2db38d59df734e8))
- add snapshot compression and decompression ([#159](https://github.com/rancher/terraform-provider-file/issues/159)) ([fc79fb6](https://github.com/rancher/terraform-provider-file/commit/fc79fb629148d5d3333ec053e0f80173d8c6146d))
- add snapshots ([#153](https://github.com/rancher/terraform-provider-file/issues/153)) ([42322ba](https://github.com/rancher/terraform-provider-file/commit/42322babc8324adf304c9466f6b1ba39517ca588))
- fix immutable release ([#268](https://github.com/rancher/terraform-provider-file/issues/268)) ([#274](https://github.com/rancher/terraform-provider-file/issues/274)) ([c3af611](https://github.com/rancher/terraform-provider-file/commit/c3af6113fb7e7ba5f1a9ff6baaccf49f34fde6d4))
- make file and snapshot contents sensitive ([#163](https://github.com/rancher/terraform-provider-file/issues/163)) ([f9beb35](https://github.com/rancher/terraform-provider-file/commit/f9beb35bca9dbd2dbf04098f64a7a18e84b1f627))
- update flake ([#183](https://github.com/rancher/terraform-provider-file/issues/183)) ([#186](https://github.com/rancher/terraform-provider-file/issues/186)) ([fd8bd23](https://github.com/rancher/terraform-provider-file/commit/fd8bd232cd0b20fca859fc3fe97c8e7494b08f72))

### Bug Fixes

- abstract OS file functions ([#6](https://github.com/rancher/terraform-provider-file/issues/6)) ([3ad0663](https://github.com/rancher/terraform-provider-file/commit/3ad0663037a4d1892a576f7181d5c9a8daaa36d8))
- add a new workflow for release candidates ([#93](https://github.com/rancher/terraform-provider-file/issues/93)) ([f50cbce](https://github.com/rancher/terraform-provider-file/commit/f50cbceeeeeb177fc4504bb5a639a042e5b09258))
- add automation to generate sub issues ([#7](https://github.com/rancher/terraform-provider-file/issues/7)) ([5f092ac](https://github.com/rancher/terraform-provider-file/commit/5f092ac3528b11da66e52ebaa05783f7d4967544))
- add back port pr ([#27](https://github.com/rancher/terraform-provider-file/issues/27)) ([f11e0f2](https://github.com/rancher/terraform-provider-file/commit/f11e0f2d0f56e583315447695c15c4159893a134))
- add checkout action before release please ([#101](https://github.com/rancher/terraform-provider-file/issues/101)) ([eb61848](https://github.com/rancher/terraform-provider-file/commit/eb6184873ccfda7367f605bbe2fbc5b032990e38))
- add console line converting object to string ([#42](https://github.com/rancher/terraform-provider-file/issues/42)) ([91ed4c1](https://github.com/rancher/terraform-provider-file/commit/91ed4c1e6d92d90b46ead078b1a775ad311ee602))
- add console line to see context ([#13](https://github.com/rancher/terraform-provider-file/issues/13)) ([b22c62a](https://github.com/rancher/terraform-provider-file/commit/b22c62a00d0ebb2292a36f3b49b58e71732b86e7))
- add console log to check context ([#38](https://github.com/rancher/terraform-provider-file/issues/38)) ([f7af5f9](https://github.com/rancher/terraform-provider-file/commit/f7af5f97cdff11919a361467df7d00e273a866c5))
- add manual backport workflow ([#128](https://github.com/rancher/terraform-provider-file/issues/128)) ([c57fe6a](https://github.com/rancher/terraform-provider-file/commit/c57fe6af0289d48f88984127897ad84327beff61))
- add release secrets from vault ([#2](https://github.com/rancher/terraform-provider-file/issues/2)) ([e5ffcc1](https://github.com/rancher/terraform-provider-file/commit/e5ffcc11a56d3b4d38fdbed0ecdb02edc587e7af))
- add team members individually to issue ([#40](https://github.com/rancher/terraform-provider-file/issues/40)) ([da1738b](https://github.com/rancher/terraform-provider-file/commit/da1738bbb0598cf3102709f1c24465cb1e9b5bc1))
- add write access to the actions permission ([#63](https://github.com/rancher/terraform-provider-file/issues/63)) ([c4c615a](https://github.com/rancher/terraform-provider-file/commit/c4c615ade0197f44adaaaac138b06f96e464d206))
- assign users to main pr ([#25](https://github.com/rancher/terraform-provider-file/issues/25)) ([ade5add](https://github.com/rancher/terraform-provider-file/commit/ade5addd2bc38b9694aa1a873cea1db8305d8245))
- backport [#263](https://github.com/rancher/terraform-provider-file/issues/263), update, and format ([#277](https://github.com/rancher/terraform-provider-file/issues/277)) ([2dfdb32](https://github.com/rancher/terraform-provider-file/commit/2dfdb32474a870fcf230a8df734ad1c72d87fce0))
- backport PR need individual assignees ([#88](https://github.com/rancher/terraform-provider-file/issues/88)) ([66b964f](https://github.com/rancher/terraform-provider-file/commit/66b964f45ca543816423bdc41cc0d0bee73ccd58))
- bump action dependencies ([0533008](https://github.com/rancher/terraform-provider-file/commit/0533008f61d18a96f9107221c4df260280919a70))
- bump dependency from 8 to 27 in tools ([#29](https://github.com/rancher/terraform-provider-file/issues/29)) ([5e205de](https://github.com/rancher/terraform-provider-file/commit/5e205dec0c11fe197d6b23c260f34117587f317e))
- bump github.com/ulikunitz/xz from 0.5.10 to 0.5.14 in /test ([#126](https://github.com/rancher/terraform-provider-file/issues/126)) ([451a101](https://github.com/rancher/terraform-provider-file/commit/451a101355a87068280b1358e077b660a5d3cac7))
- Change how we detect release please status ([#289](https://github.com/rancher/terraform-provider-file/issues/289)) ([#290](https://github.com/rancher/terraform-provider-file/issues/290)) ([56f1a01](https://github.com/rancher/terraform-provider-file/commit/56f1a01dd48718c5f084308a801b811e95272a1b))
- correct sub issue address ([#47](https://github.com/rancher/terraform-provider-file/issues/47)) ([5c22091](https://github.com/rancher/terraform-provider-file/commit/5c220916e472616dbe55604c06b158428cdb0ede))
- correct the rc calculation ([#121](https://github.com/rancher/terraform-provider-file/issues/121)) ([e3164d8](https://github.com/rancher/terraform-provider-file/commit/e3164d8a78a228ef331e9dca8bc93e89c5a189ed))
- create a new array to save labels ([#36](https://github.com/rancher/terraform-provider-file/issues/36)) ([a9b314e](https://github.com/rancher/terraform-provider-file/commit/a9b314efd486e03d35dcf32a30f65d07ea1289dd))
- create issue when a pull request hits main ([#20](https://github.com/rancher/terraform-provider-file/issues/20)) ([241b72e](https://github.com/rancher/terraform-provider-file/commit/241b72e742810a3eecb26d0a8620c83e79686901))
- fix release and release candidate race ([#221](https://github.com/rancher/terraform-provider-file/issues/221)) ([#224](https://github.com/rancher/terraform-provider-file/issues/224)) ([5e03c25](https://github.com/rancher/terraform-provider-file/commit/5e03c25da8e9e3c20ceb5f678f81bc4a9d97fe65))
- flipped conditional ([#291](https://github.com/rancher/terraform-provider-file/issues/291)) ([#292](https://github.com/rancher/terraform-provider-file/issues/292)) ([0e7a471](https://github.com/rancher/terraform-provider-file/commit/0e7a471667610f4d4343113daa2cc68cbe45aa34))
- general workflow improvements ([#80](https://github.com/rancher/terraform-provider-file/issues/80)) ([b8de47c](https://github.com/rancher/terraform-provider-file/commit/b8de47c589a5ffba34cdb8da0e7841d76a5047a5))
- get version properly ([#109](https://github.com/rancher/terraform-provider-file/issues/109)) ([5fd4d8d](https://github.com/rancher/terraform-provider-file/commit/5fd4d8d555ea5a73219e6c91f91242979d5aef73))
- give issue write permissions ([#21](https://github.com/rancher/terraform-provider-file/issues/21)) ([6c10090](https://github.com/rancher/terraform-provider-file/commit/6c1009008dd1bf0539d2ac6d9340cc608de25054))
- goreleaser tag race condition ([#188](https://github.com/rancher/terraform-provider-file/issues/188)) ([#191](https://github.com/rancher/terraform-provider-file/issues/191)) ([9a652a5](https://github.com/rancher/terraform-provider-file/commit/9a652a5d22f7e5019f691b3b436e784318050c58))
- hard code the owner and repo name ([#132](https://github.com/rancher/terraform-provider-file/issues/132)) ([a92bd56](https://github.com/rancher/terraform-provider-file/commit/a92bd56465062720741e8b49ea5f5eeb7c7bf78f))
- improve release please configuration ([#84](https://github.com/rancher/terraform-provider-file/issues/84)) ([368f3fb](https://github.com/rancher/terraform-provider-file/commit/368f3fbb449be6b932401ea5f2bec94b9911fd0a))
- manually generate release candidate tag ([#105](https://github.com/rancher/terraform-provider-file/issues/105)) ([5d83b0d](https://github.com/rancher/terraform-provider-file/commit/5d83b0d27a275566b56f4819d174c2a89b574c32))
- move release please to release branches ([#4](https://github.com/rancher/terraform-provider-file/issues/4)) ([31c5a03](https://github.com/rancher/terraform-provider-file/commit/31c5a03e8f476f3e73215ff4c732e72d185c68d4))
- only pull credentials after the release ([#68](https://github.com/rancher/terraform-provider-file/issues/68)) ([7afdc3d](https://github.com/rancher/terraform-provider-file/commit/7afdc3da8290ab07e3aa444dcd6f0645410b9476))
- publish manual releases properly ([#281](https://github.com/rancher/terraform-provider-file/issues/281)) ([#284](https://github.com/rancher/terraform-provider-file/issues/284)) ([10ca7ba](https://github.com/rancher/terraform-provider-file/commit/10ca7ba98b466cb1ff7670195fba9b0f87d28599))
- release draft only ([#280](https://github.com/rancher/terraform-provider-file/issues/280)) ([257ab79](https://github.com/rancher/terraform-provider-file/commit/257ab79fe2b212a3429fa010715c932302f5e81e))
- remove all to prevent missing file errors ([#216](https://github.com/rancher/terraform-provider-file/issues/216)) ([#219](https://github.com/rancher/terraform-provider-file/issues/219)) ([565e883](https://github.com/rancher/terraform-provider-file/commit/565e88370bb1ab36445f2be7c9a885d582c641ae))
- remove backport info from pr template ([#35](https://github.com/rancher/terraform-provider-file/issues/35)) ([147a1e4](https://github.com/rancher/terraform-provider-file/commit/147a1e4509e08aefc75054cd90d88caf53e10cc9))
- remove console line ([#41](https://github.com/rancher/terraform-provider-file/issues/41)) ([d59cbcd](https://github.com/rancher/terraform-provider-file/commit/d59cbcd61aba8d43de8201e1dea6d0aa8c530e2a))
- remove console log and change count property ([#39](https://github.com/rancher/terraform-provider-file/issues/39)) ([e9ac9a9](https://github.com/rancher/terraform-provider-file/commit/e9ac9a95c3e5a1abe6507ce9f517906a0310cab1))
- remove try ([#31](https://github.com/rancher/terraform-provider-file/issues/31)) ([6e7bc56](https://github.com/rancher/terraform-provider-file/commit/6e7bc56d5366baab8a2376cc687730aa5ee88ae4))
- remove unnecessary data ([#45](https://github.com/rancher/terraform-provider-file/issues/45)) ([f12f1c0](https://github.com/rancher/terraform-provider-file/commit/f12f1c05f50d492692ba8d7d2f8c7e4b7149e864))
- resolve client and protection flaws ([#113](https://github.com/rancher/terraform-provider-file/issues/113)) ([a839769](https://github.com/rancher/terraform-provider-file/commit/a839769d2aafd6217388358d0e8c2f229d5e2b44))
- resolve merge conflicts in backport ([#50](https://github.com/rancher/terraform-provider-file/issues/50)) ([b79b58c](https://github.com/rancher/terraform-provider-file/commit/b79b58c5d4e4d8ca1c1fcba467a290cca0172df9))
- restrict goreleaser generating rc releases ([#230](https://github.com/rancher/terraform-provider-file/issues/230)) ([#233](https://github.com/rancher/terraform-provider-file/issues/233)) ([43ab008](https://github.com/rancher/terraform-provider-file/commit/43ab008336f2bd397f8752b17cef8596596a1e50))
- set specific permissions on release workflow ([#55](https://github.com/rancher/terraform-provider-file/issues/55)) ([90d32af](https://github.com/rancher/terraform-provider-file/commit/90d32af4353b7c8f18fa5ef53efa4c601b8557b3))
- sort directory file info objects ([#209](https://github.com/rancher/terraform-provider-file/issues/209)) ([#212](https://github.com/rancher/terraform-provider-file/issues/212)) ([0772272](https://github.com/rancher/terraform-provider-file/commit/07722727ecdd0fff83afdb55d1a3a4d0bff758e1))
- tell release please not to skip the release ([#97](https://github.com/rancher/terraform-provider-file/issues/97)) ([3bb1331](https://github.com/rancher/terraform-provider-file/commit/3bb1331374fc2733745eb4e345f9778dff3fb552))
- temp file collisions ([#235](https://github.com/rancher/terraform-provider-file/issues/235)) ([#238](https://github.com/rancher/terraform-provider-file/issues/238)) ([2f47cb2](https://github.com/rancher/terraform-provider-file/commit/2f47cb2e08e2e6b1466ec20890a9fb6485cf1945))
- try setting permissions at job level ([#59](https://github.com/rancher/terraform-provider-file/issues/59)) ([aa51770](https://github.com/rancher/terraform-provider-file/commit/aa517700c1772c027df28ed603b8f9612093a1ee))
- typo in backport pr script ([#117](https://github.com/rancher/terraform-provider-file/issues/117)) ([02c56ea](https://github.com/rancher/terraform-provider-file/commit/02c56ea5ef8aa8a71eaa27a5cb581f2a8529d77e))
- update actions GitHub script and setup go ([#168](https://github.com/rancher/terraform-provider-file/issues/168)) ([4e9fa0c](https://github.com/rancher/terraform-provider-file/commit/4e9fa0cca9e496452c264dacbab1a4dcc47802ee))
- update nix ([#286](https://github.com/rancher/terraform-provider-file/issues/286)) ([#287](https://github.com/rancher/terraform-provider-file/issues/287)) ([03dfe32](https://github.com/rancher/terraform-provider-file/commit/03dfe3208cf6b987eb4a9d5a14e624d7ec358b22))
- update pull request template ([#22](https://github.com/rancher/terraform-provider-file/issues/22)) ([96b5e8c](https://github.com/rancher/terraform-provider-file/commit/96b5e8c36fafd31c67d29b99ec25662d42b02798))
- upgrade CI, improve file handling in client ([#263](https://github.com/rancher/terraform-provider-file/issues/263)) ([#266](https://github.com/rancher/terraform-provider-file/issues/266)) ([343a4aa](https://github.com/rancher/terraform-provider-file/commit/343a4aa1df3c0b38db82054a5fa22ece1b21db7b))
- use a different context ([#16](https://github.com/rancher/terraform-provider-file/issues/16)) ([55f8f9a](https://github.com/rancher/terraform-provider-file/commit/55f8f9aee6a515d0baeb23c76fe3719c8a4c8587))
- use API directly to query issues ([#37](https://github.com/rancher/terraform-provider-file/issues/37)) ([d63321b](https://github.com/rancher/terraform-provider-file/commit/d63321b3e3b4b533403a3fe2da39e897359fce99))
- Use more advanced release configuration ([#75](https://github.com/rancher/terraform-provider-file/issues/75)) ([5078fda](https://github.com/rancher/terraform-provider-file/commit/5078fdae03a05071796a46b3466f6ee1c6409a6d))
- use new path to attach sub issue ([#9](https://github.com/rancher/terraform-provider-file/issues/9)) ([814c480](https://github.com/rancher/terraform-provider-file/commit/814c480d602f25cdf7f4e14e27a8344d8a245e0b))
- use new search API and handle empty label ([#34](https://github.com/rancher/terraform-provider-file/issues/34)) ([c4dad54](https://github.com/rancher/terraform-provider-file/commit/c4dad54b852a60ec115f2309eaa4bb1c78751912))
- use rest request to get sub issues ([#33](https://github.com/rancher/terraform-provider-file/issues/33)) ([3cb32e0](https://github.com/rancher/terraform-provider-file/commit/3cb32e0d3da37d212979db230de39911a47fa3d4))
- use the API endpoint to attach the sub issue ([#11](https://github.com/rancher/terraform-provider-file/issues/11)) ([7aeb11c](https://github.com/rancher/terraform-provider-file/commit/7aeb11cd143e63a15971df2b4bf1f1b32d979b77))
- use the full payload issue ([#15](https://github.com/rancher/terraform-provider-file/issues/15)) ([7a2ebd9](https://github.com/rancher/terraform-provider-file/commit/7a2ebd955e0166cc4ca3ec285aa904989cc43948))
- use the proper variable name ([#18](https://github.com/rancher/terraform-provider-file/issues/18)) ([3d6c9eb](https://github.com/rancher/terraform-provider-file/commit/3d6c9eb5bbfd3dcbd66023ac16d02b5edf8df556))

### Miscellaneous Chores

- release v1.0.0 ([b7eeb1b](https://github.com/rancher/terraform-provider-file/commit/b7eeb1b2d6620ab5d042c8a8c265b0e8bec1a16f))
- release v2.2.0 ([#226](https://github.com/rancher/terraform-provider-file/issues/226)) ([#229](https://github.com/rancher/terraform-provider-file/issues/229)) ([6b4623a](https://github.com/rancher/terraform-provider-file/commit/6b4623a6e0de5c8cca33ec72382f1ccd76c276f2))
- **release:** bumping version number ([#139](https://github.com/rancher/terraform-provider-file/issues/139)) ([6a43cc6](https://github.com/rancher/terraform-provider-file/commit/6a43cc60fce1a61af5fdff2066006b8357a852a0))

## [2.4.0](https://github.com/rancher/terraform-provider-file/compare/v2.4.0...v2.4.0) (2026-05-19)

### ⚠ BREAKING CHANGES

- Add local directory management ([#201](https://github.com/rancher/terraform-provider-file/issues/201)) (#204)

### Features

- add data sources and organize code ([#148](https://github.com/rancher/terraform-provider-file/issues/148)) ([b0b84c1](https://github.com/rancher/terraform-provider-file/commit/b0b84c140972cc32303c2ce588a16f3cf867525d))
- Add local directory management ([#201](https://github.com/rancher/terraform-provider-file/issues/201)) ([#204](https://github.com/rancher/terraform-provider-file/issues/204)) ([6a781ea](https://github.com/rancher/terraform-provider-file/commit/6a781ea7fd67723bbfd9ab99a2db38d59df734e8))
- add snapshot compression and decompression ([#159](https://github.com/rancher/terraform-provider-file/issues/159)) ([fc79fb6](https://github.com/rancher/terraform-provider-file/commit/fc79fb629148d5d3333ec053e0f80173d8c6146d))
- add snapshots ([#153](https://github.com/rancher/terraform-provider-file/issues/153)) ([42322ba](https://github.com/rancher/terraform-provider-file/commit/42322babc8324adf304c9466f6b1ba39517ca588))
- fix immutable release ([#268](https://github.com/rancher/terraform-provider-file/issues/268)) ([#274](https://github.com/rancher/terraform-provider-file/issues/274)) ([c3af611](https://github.com/rancher/terraform-provider-file/commit/c3af6113fb7e7ba5f1a9ff6baaccf49f34fde6d4))
- make file and snapshot contents sensitive ([#163](https://github.com/rancher/terraform-provider-file/issues/163)) ([f9beb35](https://github.com/rancher/terraform-provider-file/commit/f9beb35bca9dbd2dbf04098f64a7a18e84b1f627))
- update flake ([#183](https://github.com/rancher/terraform-provider-file/issues/183)) ([#186](https://github.com/rancher/terraform-provider-file/issues/186)) ([fd8bd23](https://github.com/rancher/terraform-provider-file/commit/fd8bd232cd0b20fca859fc3fe97c8e7494b08f72))

### Bug Fixes

- abstract OS file functions ([#6](https://github.com/rancher/terraform-provider-file/issues/6)) ([3ad0663](https://github.com/rancher/terraform-provider-file/commit/3ad0663037a4d1892a576f7181d5c9a8daaa36d8))
- add a new workflow for release candidates ([#93](https://github.com/rancher/terraform-provider-file/issues/93)) ([f50cbce](https://github.com/rancher/terraform-provider-file/commit/f50cbceeeeeb177fc4504bb5a639a042e5b09258))
- add automation to generate sub issues ([#7](https://github.com/rancher/terraform-provider-file/issues/7)) ([5f092ac](https://github.com/rancher/terraform-provider-file/commit/5f092ac3528b11da66e52ebaa05783f7d4967544))
- add back port pr ([#27](https://github.com/rancher/terraform-provider-file/issues/27)) ([f11e0f2](https://github.com/rancher/terraform-provider-file/commit/f11e0f2d0f56e583315447695c15c4159893a134))
- add checkout action before release please ([#101](https://github.com/rancher/terraform-provider-file/issues/101)) ([eb61848](https://github.com/rancher/terraform-provider-file/commit/eb6184873ccfda7367f605bbe2fbc5b032990e38))
- add console line converting object to string ([#42](https://github.com/rancher/terraform-provider-file/issues/42)) ([91ed4c1](https://github.com/rancher/terraform-provider-file/commit/91ed4c1e6d92d90b46ead078b1a775ad311ee602))
- add console line to see context ([#13](https://github.com/rancher/terraform-provider-file/issues/13)) ([b22c62a](https://github.com/rancher/terraform-provider-file/commit/b22c62a00d0ebb2292a36f3b49b58e71732b86e7))
- add console log to check context ([#38](https://github.com/rancher/terraform-provider-file/issues/38)) ([f7af5f9](https://github.com/rancher/terraform-provider-file/commit/f7af5f97cdff11919a361467df7d00e273a866c5))
- add manual backport workflow ([#128](https://github.com/rancher/terraform-provider-file/issues/128)) ([c57fe6a](https://github.com/rancher/terraform-provider-file/commit/c57fe6af0289d48f88984127897ad84327beff61))
- add release secrets from vault ([#2](https://github.com/rancher/terraform-provider-file/issues/2)) ([e5ffcc1](https://github.com/rancher/terraform-provider-file/commit/e5ffcc11a56d3b4d38fdbed0ecdb02edc587e7af))
- add team members individually to issue ([#40](https://github.com/rancher/terraform-provider-file/issues/40)) ([da1738b](https://github.com/rancher/terraform-provider-file/commit/da1738bbb0598cf3102709f1c24465cb1e9b5bc1))
- add write access to the actions permission ([#63](https://github.com/rancher/terraform-provider-file/issues/63)) ([c4c615a](https://github.com/rancher/terraform-provider-file/commit/c4c615ade0197f44adaaaac138b06f96e464d206))
- assign users to main pr ([#25](https://github.com/rancher/terraform-provider-file/issues/25)) ([ade5add](https://github.com/rancher/terraform-provider-file/commit/ade5addd2bc38b9694aa1a873cea1db8305d8245))
- backport [#263](https://github.com/rancher/terraform-provider-file/issues/263), update, and format ([#277](https://github.com/rancher/terraform-provider-file/issues/277)) ([2dfdb32](https://github.com/rancher/terraform-provider-file/commit/2dfdb32474a870fcf230a8df734ad1c72d87fce0))
- backport PR need individual assignees ([#88](https://github.com/rancher/terraform-provider-file/issues/88)) ([66b964f](https://github.com/rancher/terraform-provider-file/commit/66b964f45ca543816423bdc41cc0d0bee73ccd58))
- bump action dependencies ([0533008](https://github.com/rancher/terraform-provider-file/commit/0533008f61d18a96f9107221c4df260280919a70))
- bump dependency from 8 to 27 in tools ([#29](https://github.com/rancher/terraform-provider-file/issues/29)) ([5e205de](https://github.com/rancher/terraform-provider-file/commit/5e205dec0c11fe197d6b23c260f34117587f317e))
- bump github.com/ulikunitz/xz from 0.5.10 to 0.5.14 in /test ([#126](https://github.com/rancher/terraform-provider-file/issues/126)) ([451a101](https://github.com/rancher/terraform-provider-file/commit/451a101355a87068280b1358e077b660a5d3cac7))
- correct sub issue address ([#47](https://github.com/rancher/terraform-provider-file/issues/47)) ([5c22091](https://github.com/rancher/terraform-provider-file/commit/5c220916e472616dbe55604c06b158428cdb0ede))
- correct the rc calculation ([#121](https://github.com/rancher/terraform-provider-file/issues/121)) ([e3164d8](https://github.com/rancher/terraform-provider-file/commit/e3164d8a78a228ef331e9dca8bc93e89c5a189ed))
- create a new array to save labels ([#36](https://github.com/rancher/terraform-provider-file/issues/36)) ([a9b314e](https://github.com/rancher/terraform-provider-file/commit/a9b314efd486e03d35dcf32a30f65d07ea1289dd))
- create issue when a pull request hits main ([#20](https://github.com/rancher/terraform-provider-file/issues/20)) ([241b72e](https://github.com/rancher/terraform-provider-file/commit/241b72e742810a3eecb26d0a8620c83e79686901))
- fix release and release candidate race ([#221](https://github.com/rancher/terraform-provider-file/issues/221)) ([#224](https://github.com/rancher/terraform-provider-file/issues/224)) ([5e03c25](https://github.com/rancher/terraform-provider-file/commit/5e03c25da8e9e3c20ceb5f678f81bc4a9d97fe65))
- general workflow improvements ([#80](https://github.com/rancher/terraform-provider-file/issues/80)) ([b8de47c](https://github.com/rancher/terraform-provider-file/commit/b8de47c589a5ffba34cdb8da0e7841d76a5047a5))
- get version properly ([#109](https://github.com/rancher/terraform-provider-file/issues/109)) ([5fd4d8d](https://github.com/rancher/terraform-provider-file/commit/5fd4d8d555ea5a73219e6c91f91242979d5aef73))
- give issue write permissions ([#21](https://github.com/rancher/terraform-provider-file/issues/21)) ([6c10090](https://github.com/rancher/terraform-provider-file/commit/6c1009008dd1bf0539d2ac6d9340cc608de25054))
- goreleaser tag race condition ([#188](https://github.com/rancher/terraform-provider-file/issues/188)) ([#191](https://github.com/rancher/terraform-provider-file/issues/191)) ([9a652a5](https://github.com/rancher/terraform-provider-file/commit/9a652a5d22f7e5019f691b3b436e784318050c58))
- hard code the owner and repo name ([#132](https://github.com/rancher/terraform-provider-file/issues/132)) ([a92bd56](https://github.com/rancher/terraform-provider-file/commit/a92bd56465062720741e8b49ea5f5eeb7c7bf78f))
- improve release please configuration ([#84](https://github.com/rancher/terraform-provider-file/issues/84)) ([368f3fb](https://github.com/rancher/terraform-provider-file/commit/368f3fbb449be6b932401ea5f2bec94b9911fd0a))
- manually generate release candidate tag ([#105](https://github.com/rancher/terraform-provider-file/issues/105)) ([5d83b0d](https://github.com/rancher/terraform-provider-file/commit/5d83b0d27a275566b56f4819d174c2a89b574c32))
- move release please to release branches ([#4](https://github.com/rancher/terraform-provider-file/issues/4)) ([31c5a03](https://github.com/rancher/terraform-provider-file/commit/31c5a03e8f476f3e73215ff4c732e72d185c68d4))
- only pull credentials after the release ([#68](https://github.com/rancher/terraform-provider-file/issues/68)) ([7afdc3d](https://github.com/rancher/terraform-provider-file/commit/7afdc3da8290ab07e3aa444dcd6f0645410b9476))
- publish manual releases properly ([#281](https://github.com/rancher/terraform-provider-file/issues/281)) ([#284](https://github.com/rancher/terraform-provider-file/issues/284)) ([10ca7ba](https://github.com/rancher/terraform-provider-file/commit/10ca7ba98b466cb1ff7670195fba9b0f87d28599))
- release draft only ([#280](https://github.com/rancher/terraform-provider-file/issues/280)) ([257ab79](https://github.com/rancher/terraform-provider-file/commit/257ab79fe2b212a3429fa010715c932302f5e81e))
- remove all to prevent missing file errors ([#216](https://github.com/rancher/terraform-provider-file/issues/216)) ([#219](https://github.com/rancher/terraform-provider-file/issues/219)) ([565e883](https://github.com/rancher/terraform-provider-file/commit/565e88370bb1ab36445f2be7c9a885d582c641ae))
- remove backport info from pr template ([#35](https://github.com/rancher/terraform-provider-file/issues/35)) ([147a1e4](https://github.com/rancher/terraform-provider-file/commit/147a1e4509e08aefc75054cd90d88caf53e10cc9))
- remove console line ([#41](https://github.com/rancher/terraform-provider-file/issues/41)) ([d59cbcd](https://github.com/rancher/terraform-provider-file/commit/d59cbcd61aba8d43de8201e1dea6d0aa8c530e2a))
- remove console log and change count property ([#39](https://github.com/rancher/terraform-provider-file/issues/39)) ([e9ac9a9](https://github.com/rancher/terraform-provider-file/commit/e9ac9a95c3e5a1abe6507ce9f517906a0310cab1))
- remove try ([#31](https://github.com/rancher/terraform-provider-file/issues/31)) ([6e7bc56](https://github.com/rancher/terraform-provider-file/commit/6e7bc56d5366baab8a2376cc687730aa5ee88ae4))
- remove unnecessary data ([#45](https://github.com/rancher/terraform-provider-file/issues/45)) ([f12f1c0](https://github.com/rancher/terraform-provider-file/commit/f12f1c05f50d492692ba8d7d2f8c7e4b7149e864))
- resolve client and protection flaws ([#113](https://github.com/rancher/terraform-provider-file/issues/113)) ([a839769](https://github.com/rancher/terraform-provider-file/commit/a839769d2aafd6217388358d0e8c2f229d5e2b44))
- resolve merge conflicts in backport ([#50](https://github.com/rancher/terraform-provider-file/issues/50)) ([b79b58c](https://github.com/rancher/terraform-provider-file/commit/b79b58c5d4e4d8ca1c1fcba467a290cca0172df9))
- restrict goreleaser generating rc releases ([#230](https://github.com/rancher/terraform-provider-file/issues/230)) ([#233](https://github.com/rancher/terraform-provider-file/issues/233)) ([43ab008](https://github.com/rancher/terraform-provider-file/commit/43ab008336f2bd397f8752b17cef8596596a1e50))
- set specific permissions on release workflow ([#55](https://github.com/rancher/terraform-provider-file/issues/55)) ([90d32af](https://github.com/rancher/terraform-provider-file/commit/90d32af4353b7c8f18fa5ef53efa4c601b8557b3))
- sort directory file info objects ([#209](https://github.com/rancher/terraform-provider-file/issues/209)) ([#212](https://github.com/rancher/terraform-provider-file/issues/212)) ([0772272](https://github.com/rancher/terraform-provider-file/commit/07722727ecdd0fff83afdb55d1a3a4d0bff758e1))
- tell release please not to skip the release ([#97](https://github.com/rancher/terraform-provider-file/issues/97)) ([3bb1331](https://github.com/rancher/terraform-provider-file/commit/3bb1331374fc2733745eb4e345f9778dff3fb552))
- temp file collisions ([#235](https://github.com/rancher/terraform-provider-file/issues/235)) ([#238](https://github.com/rancher/terraform-provider-file/issues/238)) ([2f47cb2](https://github.com/rancher/terraform-provider-file/commit/2f47cb2e08e2e6b1466ec20890a9fb6485cf1945))
- try setting permissions at job level ([#59](https://github.com/rancher/terraform-provider-file/issues/59)) ([aa51770](https://github.com/rancher/terraform-provider-file/commit/aa517700c1772c027df28ed603b8f9612093a1ee))
- typo in backport pr script ([#117](https://github.com/rancher/terraform-provider-file/issues/117)) ([02c56ea](https://github.com/rancher/terraform-provider-file/commit/02c56ea5ef8aa8a71eaa27a5cb581f2a8529d77e))
- update actions GitHub script and setup go ([#168](https://github.com/rancher/terraform-provider-file/issues/168)) ([4e9fa0c](https://github.com/rancher/terraform-provider-file/commit/4e9fa0cca9e496452c264dacbab1a4dcc47802ee))
- update nix ([#286](https://github.com/rancher/terraform-provider-file/issues/286)) ([#287](https://github.com/rancher/terraform-provider-file/issues/287)) ([03dfe32](https://github.com/rancher/terraform-provider-file/commit/03dfe3208cf6b987eb4a9d5a14e624d7ec358b22))
- update pull request template ([#22](https://github.com/rancher/terraform-provider-file/issues/22)) ([96b5e8c](https://github.com/rancher/terraform-provider-file/commit/96b5e8c36fafd31c67d29b99ec25662d42b02798))
- upgrade CI, improve file handling in client ([#263](https://github.com/rancher/terraform-provider-file/issues/263)) ([#266](https://github.com/rancher/terraform-provider-file/issues/266)) ([343a4aa](https://github.com/rancher/terraform-provider-file/commit/343a4aa1df3c0b38db82054a5fa22ece1b21db7b))
- use a different context ([#16](https://github.com/rancher/terraform-provider-file/issues/16)) ([55f8f9a](https://github.com/rancher/terraform-provider-file/commit/55f8f9aee6a515d0baeb23c76fe3719c8a4c8587))
- use API directly to query issues ([#37](https://github.com/rancher/terraform-provider-file/issues/37)) ([d63321b](https://github.com/rancher/terraform-provider-file/commit/d63321b3e3b4b533403a3fe2da39e897359fce99))
- Use more advanced release configuration ([#75](https://github.com/rancher/terraform-provider-file/issues/75)) ([5078fda](https://github.com/rancher/terraform-provider-file/commit/5078fdae03a05071796a46b3466f6ee1c6409a6d))
- use new path to attach sub issue ([#9](https://github.com/rancher/terraform-provider-file/issues/9)) ([814c480](https://github.com/rancher/terraform-provider-file/commit/814c480d602f25cdf7f4e14e27a8344d8a245e0b))
- use new search API and handle empty label ([#34](https://github.com/rancher/terraform-provider-file/issues/34)) ([c4dad54](https://github.com/rancher/terraform-provider-file/commit/c4dad54b852a60ec115f2309eaa4bb1c78751912))
- use rest request to get sub issues ([#33](https://github.com/rancher/terraform-provider-file/issues/33)) ([3cb32e0](https://github.com/rancher/terraform-provider-file/commit/3cb32e0d3da37d212979db230de39911a47fa3d4))
- use the API endpoint to attach the sub issue ([#11](https://github.com/rancher/terraform-provider-file/issues/11)) ([7aeb11c](https://github.com/rancher/terraform-provider-file/commit/7aeb11cd143e63a15971df2b4bf1f1b32d979b77))
- use the full payload issue ([#15](https://github.com/rancher/terraform-provider-file/issues/15)) ([7a2ebd9](https://github.com/rancher/terraform-provider-file/commit/7a2ebd955e0166cc4ca3ec285aa904989cc43948))
- use the proper variable name ([#18](https://github.com/rancher/terraform-provider-file/issues/18)) ([3d6c9eb](https://github.com/rancher/terraform-provider-file/commit/3d6c9eb5bbfd3dcbd66023ac16d02b5edf8df556))

### Miscellaneous Chores

- release v1.0.0 ([b7eeb1b](https://github.com/rancher/terraform-provider-file/commit/b7eeb1b2d6620ab5d042c8a8c265b0e8bec1a16f))
- release v2.2.0 ([#226](https://github.com/rancher/terraform-provider-file/issues/226)) ([#229](https://github.com/rancher/terraform-provider-file/issues/229)) ([6b4623a](https://github.com/rancher/terraform-provider-file/commit/6b4623a6e0de5c8cca33ec72382f1ccd76c276f2))
- **release:** bumping version number ([#139](https://github.com/rancher/terraform-provider-file/issues/139)) ([6a43cc6](https://github.com/rancher/terraform-provider-file/commit/6a43cc60fce1a61af5fdff2066006b8357a852a0))

## [2.4.0](https://github.com/rancher/terraform-provider-file/compare/v2.3.0...v2.4.0) (2026-05-19)

### ⚠ BREAKING CHANGES

- Add local directory management ([#201](https://github.com/rancher/terraform-provider-file/issues/201)) (#204)

### Features

- add data sources and organize code ([#148](https://github.com/rancher/terraform-provider-file/issues/148)) ([b0b84c1](https://github.com/rancher/terraform-provider-file/commit/b0b84c140972cc32303c2ce588a16f3cf867525d))
- Add local directory management ([#201](https://github.com/rancher/terraform-provider-file/issues/201)) ([#204](https://github.com/rancher/terraform-provider-file/issues/204)) ([6a781ea](https://github.com/rancher/terraform-provider-file/commit/6a781ea7fd67723bbfd9ab99a2db38d59df734e8))
- add snapshot compression and decompression ([#159](https://github.com/rancher/terraform-provider-file/issues/159)) ([fc79fb6](https://github.com/rancher/terraform-provider-file/commit/fc79fb629148d5d3333ec053e0f80173d8c6146d))
- add snapshots ([#153](https://github.com/rancher/terraform-provider-file/issues/153)) ([42322ba](https://github.com/rancher/terraform-provider-file/commit/42322babc8324adf304c9466f6b1ba39517ca588))
- fix immutable release ([#268](https://github.com/rancher/terraform-provider-file/issues/268)) ([#274](https://github.com/rancher/terraform-provider-file/issues/274)) ([c3af611](https://github.com/rancher/terraform-provider-file/commit/c3af6113fb7e7ba5f1a9ff6baaccf49f34fde6d4))
- make file and snapshot contents sensitive ([#163](https://github.com/rancher/terraform-provider-file/issues/163)) ([f9beb35](https://github.com/rancher/terraform-provider-file/commit/f9beb35bca9dbd2dbf04098f64a7a18e84b1f627))
- update flake ([#183](https://github.com/rancher/terraform-provider-file/issues/183)) ([#186](https://github.com/rancher/terraform-provider-file/issues/186)) ([fd8bd23](https://github.com/rancher/terraform-provider-file/commit/fd8bd232cd0b20fca859fc3fe97c8e7494b08f72))

### Bug Fixes

- abstract OS file functions ([#6](https://github.com/rancher/terraform-provider-file/issues/6)) ([3ad0663](https://github.com/rancher/terraform-provider-file/commit/3ad0663037a4d1892a576f7181d5c9a8daaa36d8))
- add a new workflow for release candidates ([#93](https://github.com/rancher/terraform-provider-file/issues/93)) ([f50cbce](https://github.com/rancher/terraform-provider-file/commit/f50cbceeeeeb177fc4504bb5a639a042e5b09258))
- add automation to generate sub issues ([#7](https://github.com/rancher/terraform-provider-file/issues/7)) ([5f092ac](https://github.com/rancher/terraform-provider-file/commit/5f092ac3528b11da66e52ebaa05783f7d4967544))
- add back port pr ([#27](https://github.com/rancher/terraform-provider-file/issues/27)) ([f11e0f2](https://github.com/rancher/terraform-provider-file/commit/f11e0f2d0f56e583315447695c15c4159893a134))
- add checkout action before release please ([#101](https://github.com/rancher/terraform-provider-file/issues/101)) ([eb61848](https://github.com/rancher/terraform-provider-file/commit/eb6184873ccfda7367f605bbe2fbc5b032990e38))
- add console line converting object to string ([#42](https://github.com/rancher/terraform-provider-file/issues/42)) ([91ed4c1](https://github.com/rancher/terraform-provider-file/commit/91ed4c1e6d92d90b46ead078b1a775ad311ee602))
- add console line to see context ([#13](https://github.com/rancher/terraform-provider-file/issues/13)) ([b22c62a](https://github.com/rancher/terraform-provider-file/commit/b22c62a00d0ebb2292a36f3b49b58e71732b86e7))
- add console log to check context ([#38](https://github.com/rancher/terraform-provider-file/issues/38)) ([f7af5f9](https://github.com/rancher/terraform-provider-file/commit/f7af5f97cdff11919a361467df7d00e273a866c5))
- add manual backport workflow ([#128](https://github.com/rancher/terraform-provider-file/issues/128)) ([c57fe6a](https://github.com/rancher/terraform-provider-file/commit/c57fe6af0289d48f88984127897ad84327beff61))
- add release secrets from vault ([#2](https://github.com/rancher/terraform-provider-file/issues/2)) ([e5ffcc1](https://github.com/rancher/terraform-provider-file/commit/e5ffcc11a56d3b4d38fdbed0ecdb02edc587e7af))
- add team members individually to issue ([#40](https://github.com/rancher/terraform-provider-file/issues/40)) ([da1738b](https://github.com/rancher/terraform-provider-file/commit/da1738bbb0598cf3102709f1c24465cb1e9b5bc1))
- add write access to the actions permission ([#63](https://github.com/rancher/terraform-provider-file/issues/63)) ([c4c615a](https://github.com/rancher/terraform-provider-file/commit/c4c615ade0197f44adaaaac138b06f96e464d206))
- assign users to main pr ([#25](https://github.com/rancher/terraform-provider-file/issues/25)) ([ade5add](https://github.com/rancher/terraform-provider-file/commit/ade5addd2bc38b9694aa1a873cea1db8305d8245))
- backport [#263](https://github.com/rancher/terraform-provider-file/issues/263), update, and format ([#277](https://github.com/rancher/terraform-provider-file/issues/277)) ([2dfdb32](https://github.com/rancher/terraform-provider-file/commit/2dfdb32474a870fcf230a8df734ad1c72d87fce0))
- backport PR need individual assignees ([#88](https://github.com/rancher/terraform-provider-file/issues/88)) ([66b964f](https://github.com/rancher/terraform-provider-file/commit/66b964f45ca543816423bdc41cc0d0bee73ccd58))
- bump action dependencies ([0533008](https://github.com/rancher/terraform-provider-file/commit/0533008f61d18a96f9107221c4df260280919a70))
- bump dependency from 8 to 27 in tools ([#29](https://github.com/rancher/terraform-provider-file/issues/29)) ([5e205de](https://github.com/rancher/terraform-provider-file/commit/5e205dec0c11fe197d6b23c260f34117587f317e))
- bump github.com/ulikunitz/xz from 0.5.10 to 0.5.14 in /test ([#126](https://github.com/rancher/terraform-provider-file/issues/126)) ([451a101](https://github.com/rancher/terraform-provider-file/commit/451a101355a87068280b1358e077b660a5d3cac7))
- correct sub issue address ([#47](https://github.com/rancher/terraform-provider-file/issues/47)) ([5c22091](https://github.com/rancher/terraform-provider-file/commit/5c220916e472616dbe55604c06b158428cdb0ede))
- correct the rc calculation ([#121](https://github.com/rancher/terraform-provider-file/issues/121)) ([e3164d8](https://github.com/rancher/terraform-provider-file/commit/e3164d8a78a228ef331e9dca8bc93e89c5a189ed))
- create a new array to save labels ([#36](https://github.com/rancher/terraform-provider-file/issues/36)) ([a9b314e](https://github.com/rancher/terraform-provider-file/commit/a9b314efd486e03d35dcf32a30f65d07ea1289dd))
- create issue when a pull request hits main ([#20](https://github.com/rancher/terraform-provider-file/issues/20)) ([241b72e](https://github.com/rancher/terraform-provider-file/commit/241b72e742810a3eecb26d0a8620c83e79686901))
- fix release and release candidate race ([#221](https://github.com/rancher/terraform-provider-file/issues/221)) ([#224](https://github.com/rancher/terraform-provider-file/issues/224)) ([5e03c25](https://github.com/rancher/terraform-provider-file/commit/5e03c25da8e9e3c20ceb5f678f81bc4a9d97fe65))
- general workflow improvements ([#80](https://github.com/rancher/terraform-provider-file/issues/80)) ([b8de47c](https://github.com/rancher/terraform-provider-file/commit/b8de47c589a5ffba34cdb8da0e7841d76a5047a5))
- get version properly ([#109](https://github.com/rancher/terraform-provider-file/issues/109)) ([5fd4d8d](https://github.com/rancher/terraform-provider-file/commit/5fd4d8d555ea5a73219e6c91f91242979d5aef73))
- give issue write permissions ([#21](https://github.com/rancher/terraform-provider-file/issues/21)) ([6c10090](https://github.com/rancher/terraform-provider-file/commit/6c1009008dd1bf0539d2ac6d9340cc608de25054))
- goreleaser tag race condition ([#188](https://github.com/rancher/terraform-provider-file/issues/188)) ([#191](https://github.com/rancher/terraform-provider-file/issues/191)) ([9a652a5](https://github.com/rancher/terraform-provider-file/commit/9a652a5d22f7e5019f691b3b436e784318050c58))
- hard code the owner and repo name ([#132](https://github.com/rancher/terraform-provider-file/issues/132)) ([a92bd56](https://github.com/rancher/terraform-provider-file/commit/a92bd56465062720741e8b49ea5f5eeb7c7bf78f))
- improve release please configuration ([#84](https://github.com/rancher/terraform-provider-file/issues/84)) ([368f3fb](https://github.com/rancher/terraform-provider-file/commit/368f3fbb449be6b932401ea5f2bec94b9911fd0a))
- manually generate release candidate tag ([#105](https://github.com/rancher/terraform-provider-file/issues/105)) ([5d83b0d](https://github.com/rancher/terraform-provider-file/commit/5d83b0d27a275566b56f4819d174c2a89b574c32))
- move release please to release branches ([#4](https://github.com/rancher/terraform-provider-file/issues/4)) ([31c5a03](https://github.com/rancher/terraform-provider-file/commit/31c5a03e8f476f3e73215ff4c732e72d185c68d4))
- only pull credentials after the release ([#68](https://github.com/rancher/terraform-provider-file/issues/68)) ([7afdc3d](https://github.com/rancher/terraform-provider-file/commit/7afdc3da8290ab07e3aa444dcd6f0645410b9476))
- publish manual releases properly ([#281](https://github.com/rancher/terraform-provider-file/issues/281)) ([#284](https://github.com/rancher/terraform-provider-file/issues/284)) ([10ca7ba](https://github.com/rancher/terraform-provider-file/commit/10ca7ba98b466cb1ff7670195fba9b0f87d28599))
- release draft only ([#280](https://github.com/rancher/terraform-provider-file/issues/280)) ([257ab79](https://github.com/rancher/terraform-provider-file/commit/257ab79fe2b212a3429fa010715c932302f5e81e))
- remove all to prevent missing file errors ([#216](https://github.com/rancher/terraform-provider-file/issues/216)) ([#219](https://github.com/rancher/terraform-provider-file/issues/219)) ([565e883](https://github.com/rancher/terraform-provider-file/commit/565e88370bb1ab36445f2be7c9a885d582c641ae))
- remove backport info from pr template ([#35](https://github.com/rancher/terraform-provider-file/issues/35)) ([147a1e4](https://github.com/rancher/terraform-provider-file/commit/147a1e4509e08aefc75054cd90d88caf53e10cc9))
- remove console line ([#41](https://github.com/rancher/terraform-provider-file/issues/41)) ([d59cbcd](https://github.com/rancher/terraform-provider-file/commit/d59cbcd61aba8d43de8201e1dea6d0aa8c530e2a))
- remove console log and change count property ([#39](https://github.com/rancher/terraform-provider-file/issues/39)) ([e9ac9a9](https://github.com/rancher/terraform-provider-file/commit/e9ac9a95c3e5a1abe6507ce9f517906a0310cab1))
- remove try ([#31](https://github.com/rancher/terraform-provider-file/issues/31)) ([6e7bc56](https://github.com/rancher/terraform-provider-file/commit/6e7bc56d5366baab8a2376cc687730aa5ee88ae4))
- remove unnecessary data ([#45](https://github.com/rancher/terraform-provider-file/issues/45)) ([f12f1c0](https://github.com/rancher/terraform-provider-file/commit/f12f1c05f50d492692ba8d7d2f8c7e4b7149e864))
- resolve client and protection flaws ([#113](https://github.com/rancher/terraform-provider-file/issues/113)) ([a839769](https://github.com/rancher/terraform-provider-file/commit/a839769d2aafd6217388358d0e8c2f229d5e2b44))
- resolve merge conflicts in backport ([#50](https://github.com/rancher/terraform-provider-file/issues/50)) ([b79b58c](https://github.com/rancher/terraform-provider-file/commit/b79b58c5d4e4d8ca1c1fcba467a290cca0172df9))
- restrict goreleaser generating rc releases ([#230](https://github.com/rancher/terraform-provider-file/issues/230)) ([#233](https://github.com/rancher/terraform-provider-file/issues/233)) ([43ab008](https://github.com/rancher/terraform-provider-file/commit/43ab008336f2bd397f8752b17cef8596596a1e50))
- set specific permissions on release workflow ([#55](https://github.com/rancher/terraform-provider-file/issues/55)) ([90d32af](https://github.com/rancher/terraform-provider-file/commit/90d32af4353b7c8f18fa5ef53efa4c601b8557b3))
- sort directory file info objects ([#209](https://github.com/rancher/terraform-provider-file/issues/209)) ([#212](https://github.com/rancher/terraform-provider-file/issues/212)) ([0772272](https://github.com/rancher/terraform-provider-file/commit/07722727ecdd0fff83afdb55d1a3a4d0bff758e1))
- tell release please not to skip the release ([#97](https://github.com/rancher/terraform-provider-file/issues/97)) ([3bb1331](https://github.com/rancher/terraform-provider-file/commit/3bb1331374fc2733745eb4e345f9778dff3fb552))
- temp file collisions ([#235](https://github.com/rancher/terraform-provider-file/issues/235)) ([#238](https://github.com/rancher/terraform-provider-file/issues/238)) ([2f47cb2](https://github.com/rancher/terraform-provider-file/commit/2f47cb2e08e2e6b1466ec20890a9fb6485cf1945))
- try setting permissions at job level ([#59](https://github.com/rancher/terraform-provider-file/issues/59)) ([aa51770](https://github.com/rancher/terraform-provider-file/commit/aa517700c1772c027df28ed603b8f9612093a1ee))
- typo in backport pr script ([#117](https://github.com/rancher/terraform-provider-file/issues/117)) ([02c56ea](https://github.com/rancher/terraform-provider-file/commit/02c56ea5ef8aa8a71eaa27a5cb581f2a8529d77e))
- update actions GitHub script and setup go ([#168](https://github.com/rancher/terraform-provider-file/issues/168)) ([4e9fa0c](https://github.com/rancher/terraform-provider-file/commit/4e9fa0cca9e496452c264dacbab1a4dcc47802ee))
- update pull request template ([#22](https://github.com/rancher/terraform-provider-file/issues/22)) ([96b5e8c](https://github.com/rancher/terraform-provider-file/commit/96b5e8c36fafd31c67d29b99ec25662d42b02798))
- upgrade CI, improve file handling in client ([#263](https://github.com/rancher/terraform-provider-file/issues/263)) ([#266](https://github.com/rancher/terraform-provider-file/issues/266)) ([343a4aa](https://github.com/rancher/terraform-provider-file/commit/343a4aa1df3c0b38db82054a5fa22ece1b21db7b))
- use a different context ([#16](https://github.com/rancher/terraform-provider-file/issues/16)) ([55f8f9a](https://github.com/rancher/terraform-provider-file/commit/55f8f9aee6a515d0baeb23c76fe3719c8a4c8587))
- use API directly to query issues ([#37](https://github.com/rancher/terraform-provider-file/issues/37)) ([d63321b](https://github.com/rancher/terraform-provider-file/commit/d63321b3e3b4b533403a3fe2da39e897359fce99))
- Use more advanced release configuration ([#75](https://github.com/rancher/terraform-provider-file/issues/75)) ([5078fda](https://github.com/rancher/terraform-provider-file/commit/5078fdae03a05071796a46b3466f6ee1c6409a6d))
- use new path to attach sub issue ([#9](https://github.com/rancher/terraform-provider-file/issues/9)) ([814c480](https://github.com/rancher/terraform-provider-file/commit/814c480d602f25cdf7f4e14e27a8344d8a245e0b))
- use new search API and handle empty label ([#34](https://github.com/rancher/terraform-provider-file/issues/34)) ([c4dad54](https://github.com/rancher/terraform-provider-file/commit/c4dad54b852a60ec115f2309eaa4bb1c78751912))
- use rest request to get sub issues ([#33](https://github.com/rancher/terraform-provider-file/issues/33)) ([3cb32e0](https://github.com/rancher/terraform-provider-file/commit/3cb32e0d3da37d212979db230de39911a47fa3d4))
- use the API endpoint to attach the sub issue ([#11](https://github.com/rancher/terraform-provider-file/issues/11)) ([7aeb11c](https://github.com/rancher/terraform-provider-file/commit/7aeb11cd143e63a15971df2b4bf1f1b32d979b77))
- use the full payload issue ([#15](https://github.com/rancher/terraform-provider-file/issues/15)) ([7a2ebd9](https://github.com/rancher/terraform-provider-file/commit/7a2ebd955e0166cc4ca3ec285aa904989cc43948))
- use the proper variable name ([#18](https://github.com/rancher/terraform-provider-file/issues/18)) ([3d6c9eb](https://github.com/rancher/terraform-provider-file/commit/3d6c9eb5bbfd3dcbd66023ac16d02b5edf8df556))

### Miscellaneous Chores

- release v1.0.0 ([b7eeb1b](https://github.com/rancher/terraform-provider-file/commit/b7eeb1b2d6620ab5d042c8a8c265b0e8bec1a16f))
- release v2.2.0 ([#226](https://github.com/rancher/terraform-provider-file/issues/226)) ([#229](https://github.com/rancher/terraform-provider-file/issues/229)) ([6b4623a](https://github.com/rancher/terraform-provider-file/commit/6b4623a6e0de5c8cca33ec72382f1ccd76c276f2))
- **release:** bumping version number ([#139](https://github.com/rancher/terraform-provider-file/issues/139)) ([6a43cc6](https://github.com/rancher/terraform-provider-file/commit/6a43cc60fce1a61af5fdff2066006b8357a852a0))

## [2.3.0](https://github.com/rancher/terraform-provider-file/compare/v2.2.3...v2.3.0) (2026-05-19)

### Features

- fix immutable release ([#268](https://github.com/rancher/terraform-provider-file/issues/268)) ([#274](https://github.com/rancher/terraform-provider-file/issues/274)) ([c3af611](https://github.com/rancher/terraform-provider-file/commit/c3af6113fb7e7ba5f1a9ff6baaccf49f34fde6d4))

### Bug Fixes

- backport [#263](https://github.com/rancher/terraform-provider-file/issues/263), update, and format ([#277](https://github.com/rancher/terraform-provider-file/issues/277)) ([2dfdb32](https://github.com/rancher/terraform-provider-file/commit/2dfdb32474a870fcf230a8df734ad1c72d87fce0))

## [2.2.3](https://github.com/rancher/terraform-provider-file/compare/v2.2.2...v2.2.3) (2026-05-16)

### Bug Fixes

- upgrade CI, improve file handling in client ([#263](https://github.com/rancher/terraform-provider-file/issues/263)) ([#266](https://github.com/rancher/terraform-provider-file/issues/266)) ([343a4aa](https://github.com/rancher/terraform-provider-file/commit/343a4aa1df3c0b38db82054a5fa22ece1b21db7b))

## [2.2.2](https://github.com/rancher/terraform-provider-file/compare/v2.2.1...v2.2.2) (2025-10-04)

### Bug Fixes

- temp file collisions ([#235](https://github.com/rancher/terraform-provider-file/issues/235)) ([#238](https://github.com/rancher/terraform-provider-file/issues/238)) ([2f47cb2](https://github.com/rancher/terraform-provider-file/commit/2f47cb2e08e2e6b1466ec20890a9fb6485cf1945))

## [2.2.1](https://github.com/rancher/terraform-provider-file/compare/v2.2.0...v2.2.1) (2025-10-04)

### Bug Fixes

- restrict goreleaser generating rc releases ([#230](https://github.com/rancher/terraform-provider-file/issues/230)) ([#233](https://github.com/rancher/terraform-provider-file/issues/233)) ([43ab008](https://github.com/rancher/terraform-provider-file/commit/43ab008336f2bd397f8752b17cef8596596a1e50))

## [2.2.0](https://github.com/rancher/terraform-provider-file/compare/v2.0.2...v2.2.0) (2025-10-04)

### Bug Fixes

- fix release and release candidate race ([#221](https://github.com/rancher/terraform-provider-file/issues/221)) ([#224](https://github.com/rancher/terraform-provider-file/issues/224)) ([5e03c25](https://github.com/rancher/terraform-provider-file/commit/5e03c25da8e9e3c20ceb5f678f81bc4a9d97fe65))

### Miscellaneous Chores

- release v2.2.0 ([#226](https://github.com/rancher/terraform-provider-file/issues/226)) ([#229](https://github.com/rancher/terraform-provider-file/issues/229)) ([6b4623a](https://github.com/rancher/terraform-provider-file/commit/6b4623a6e0de5c8cca33ec72382f1ccd76c276f2))

## [2.0.2](https://github.com/rancher/terraform-provider-file/compare/v2.0.1...v2.0.2) (2025-10-03)

### Bug Fixes

- remove all to prevent missing file errors ([#216](https://github.com/rancher/terraform-provider-file/issues/216)) ([#219](https://github.com/rancher/terraform-provider-file/issues/219)) ([565e883](https://github.com/rancher/terraform-provider-file/commit/565e88370bb1ab36445f2be7c9a885d582c641ae))

## [2.0.1](https://github.com/rancher/terraform-provider-file/compare/v2.0.0...v2.0.1) (2025-10-02)

### Bug Fixes

- sort directory file info objects ([#209](https://github.com/rancher/terraform-provider-file/issues/209)) ([#212](https://github.com/rancher/terraform-provider-file/issues/212)) ([0772272](https://github.com/rancher/terraform-provider-file/commit/07722727ecdd0fff83afdb55d1a3a4d0bff758e1))

## [2.0.0](https://github.com/rancher/terraform-provider-file/compare/v1.1.1...v2.0.0) (2025-10-01)

### ⚠ BREAKING CHANGES

- Add local directory management ([#201](https://github.com/rancher/terraform-provider-file/issues/201)) (#204)

### Features

- Add local directory management ([#201](https://github.com/rancher/terraform-provider-file/issues/201)) ([#204](https://github.com/rancher/terraform-provider-file/issues/204)) ([6a781ea](https://github.com/rancher/terraform-provider-file/commit/6a781ea7fd67723bbfd9ab99a2db38d59df734e8))

## [1.1.1](https://github.com/rancher/terraform-provider-file/compare/v1.1.0...v1.1.1) (2025-09-20)

### Bug Fixes

- goreleaser tag race condition ([#188](https://github.com/rancher/terraform-provider-file/issues/188)) ([#191](https://github.com/rancher/terraform-provider-file/issues/191)) ([9a652a5](https://github.com/rancher/terraform-provider-file/commit/9a652a5d22f7e5019f691b3b436e784318050c58))

## [1.1.0](https://github.com/rancher/terraform-provider-file/compare/v1.0.0...v1.1.0) (2025-09-19)

### Features

- update flake ([#183](https://github.com/rancher/terraform-provider-file/issues/183)) ([#186](https://github.com/rancher/terraform-provider-file/issues/186)) ([fd8bd23](https://github.com/rancher/terraform-provider-file/commit/fd8bd232cd0b20fca859fc3fe97c8e7494b08f72))

## [1.0.0](https://github.com/rancher/terraform-provider-file/compare/v0.1.0...v1.0.0) (2025-09-19)

### Features

- add data sources and organize code ([#148](https://github.com/rancher/terraform-provider-file/issues/148)) ([b0b84c1](https://github.com/rancher/terraform-provider-file/commit/b0b84c140972cc32303c2ce588a16f3cf867525d))
- add snapshot compression and decompression ([#159](https://github.com/rancher/terraform-provider-file/issues/159)) ([fc79fb6](https://github.com/rancher/terraform-provider-file/commit/fc79fb629148d5d3333ec053e0f80173d8c6146d))
- add snapshots ([#153](https://github.com/rancher/terraform-provider-file/issues/153)) ([42322ba](https://github.com/rancher/terraform-provider-file/commit/42322babc8324adf304c9466f6b1ba39517ca588))
- make file and snapshot contents sensitive ([#163](https://github.com/rancher/terraform-provider-file/issues/163)) ([f9beb35](https://github.com/rancher/terraform-provider-file/commit/f9beb35bca9dbd2dbf04098f64a7a18e84b1f627))

### Bug Fixes

- abstract OS file functions ([#6](https://github.com/rancher/terraform-provider-file/issues/6)) ([3ad0663](https://github.com/rancher/terraform-provider-file/commit/3ad0663037a4d1892a576f7181d5c9a8daaa36d8))
- add a new workflow for release candidates ([#93](https://github.com/rancher/terraform-provider-file/issues/93)) ([f50cbce](https://github.com/rancher/terraform-provider-file/commit/f50cbceeeeeb177fc4504bb5a639a042e5b09258))
- add automation to generate sub issues ([#7](https://github.com/rancher/terraform-provider-file/issues/7)) ([5f092ac](https://github.com/rancher/terraform-provider-file/commit/5f092ac3528b11da66e52ebaa05783f7d4967544))
- add back port pr ([#27](https://github.com/rancher/terraform-provider-file/issues/27)) ([f11e0f2](https://github.com/rancher/terraform-provider-file/commit/f11e0f2d0f56e583315447695c15c4159893a134))
- add checkout action before release please ([#101](https://github.com/rancher/terraform-provider-file/issues/101)) ([eb61848](https://github.com/rancher/terraform-provider-file/commit/eb6184873ccfda7367f605bbe2fbc5b032990e38))
- add console line converting object to string ([#42](https://github.com/rancher/terraform-provider-file/issues/42)) ([91ed4c1](https://github.com/rancher/terraform-provider-file/commit/91ed4c1e6d92d90b46ead078b1a775ad311ee602))
- add console line to see context ([#13](https://github.com/rancher/terraform-provider-file/issues/13)) ([b22c62a](https://github.com/rancher/terraform-provider-file/commit/b22c62a00d0ebb2292a36f3b49b58e71732b86e7))
- add console log to check context ([#38](https://github.com/rancher/terraform-provider-file/issues/38)) ([f7af5f9](https://github.com/rancher/terraform-provider-file/commit/f7af5f97cdff11919a361467df7d00e273a866c5))
- add manual backport workflow ([#128](https://github.com/rancher/terraform-provider-file/issues/128)) ([c57fe6a](https://github.com/rancher/terraform-provider-file/commit/c57fe6af0289d48f88984127897ad84327beff61))
- add release secrets from vault ([#2](https://github.com/rancher/terraform-provider-file/issues/2)) ([e5ffcc1](https://github.com/rancher/terraform-provider-file/commit/e5ffcc11a56d3b4d38fdbed0ecdb02edc587e7af))
- add team members individually to issue ([#40](https://github.com/rancher/terraform-provider-file/issues/40)) ([da1738b](https://github.com/rancher/terraform-provider-file/commit/da1738bbb0598cf3102709f1c24465cb1e9b5bc1))
- add write access to the actions permission ([#63](https://github.com/rancher/terraform-provider-file/issues/63)) ([c4c615a](https://github.com/rancher/terraform-provider-file/commit/c4c615ade0197f44adaaaac138b06f96e464d206))
- assign users to main pr ([#25](https://github.com/rancher/terraform-provider-file/issues/25)) ([ade5add](https://github.com/rancher/terraform-provider-file/commit/ade5addd2bc38b9694aa1a873cea1db8305d8245))
- backport PR need individual assignees ([#88](https://github.com/rancher/terraform-provider-file/issues/88)) ([66b964f](https://github.com/rancher/terraform-provider-file/commit/66b964f45ca543816423bdc41cc0d0bee73ccd58))
- bump action dependencies ([0533008](https://github.com/rancher/terraform-provider-file/commit/0533008f61d18a96f9107221c4df260280919a70))
- bump dependency from 8 to 27 in tools ([#29](https://github.com/rancher/terraform-provider-file/issues/29)) ([5e205de](https://github.com/rancher/terraform-provider-file/commit/5e205dec0c11fe197d6b23c260f34117587f317e))
- bump github.com/ulikunitz/xz from 0.5.10 to 0.5.14 in /test ([#126](https://github.com/rancher/terraform-provider-file/issues/126)) ([451a101](https://github.com/rancher/terraform-provider-file/commit/451a101355a87068280b1358e077b660a5d3cac7))
- correct sub issue address ([#47](https://github.com/rancher/terraform-provider-file/issues/47)) ([5c22091](https://github.com/rancher/terraform-provider-file/commit/5c220916e472616dbe55604c06b158428cdb0ede))
- correct the rc calculation ([#121](https://github.com/rancher/terraform-provider-file/issues/121)) ([e3164d8](https://github.com/rancher/terraform-provider-file/commit/e3164d8a78a228ef331e9dca8bc93e89c5a189ed))
- create a new array to save labels ([#36](https://github.com/rancher/terraform-provider-file/issues/36)) ([a9b314e](https://github.com/rancher/terraform-provider-file/commit/a9b314efd486e03d35dcf32a30f65d07ea1289dd))
- create issue when a pull request hits main ([#20](https://github.com/rancher/terraform-provider-file/issues/20)) ([241b72e](https://github.com/rancher/terraform-provider-file/commit/241b72e742810a3eecb26d0a8620c83e79686901))
- general workflow improvements ([#80](https://github.com/rancher/terraform-provider-file/issues/80)) ([b8de47c](https://github.com/rancher/terraform-provider-file/commit/b8de47c589a5ffba34cdb8da0e7841d76a5047a5))
- get version properly ([#109](https://github.com/rancher/terraform-provider-file/issues/109)) ([5fd4d8d](https://github.com/rancher/terraform-provider-file/commit/5fd4d8d555ea5a73219e6c91f91242979d5aef73))
- give issue write permissions ([#21](https://github.com/rancher/terraform-provider-file/issues/21)) ([6c10090](https://github.com/rancher/terraform-provider-file/commit/6c1009008dd1bf0539d2ac6d9340cc608de25054))
- hard code the owner and repo name ([#132](https://github.com/rancher/terraform-provider-file/issues/132)) ([a92bd56](https://github.com/rancher/terraform-provider-file/commit/a92bd56465062720741e8b49ea5f5eeb7c7bf78f))
- improve release please configuration ([#84](https://github.com/rancher/terraform-provider-file/issues/84)) ([368f3fb](https://github.com/rancher/terraform-provider-file/commit/368f3fbb449be6b932401ea5f2bec94b9911fd0a))
- manually generate release candidate tag ([#105](https://github.com/rancher/terraform-provider-file/issues/105)) ([5d83b0d](https://github.com/rancher/terraform-provider-file/commit/5d83b0d27a275566b56f4819d174c2a89b574c32))
- move release please to release branches ([#4](https://github.com/rancher/terraform-provider-file/issues/4)) ([31c5a03](https://github.com/rancher/terraform-provider-file/commit/31c5a03e8f476f3e73215ff4c732e72d185c68d4))
- only pull credentials after the release ([#68](https://github.com/rancher/terraform-provider-file/issues/68)) ([7afdc3d](https://github.com/rancher/terraform-provider-file/commit/7afdc3da8290ab07e3aa444dcd6f0645410b9476))
- remove backport info from pr template ([#35](https://github.com/rancher/terraform-provider-file/issues/35)) ([147a1e4](https://github.com/rancher/terraform-provider-file/commit/147a1e4509e08aefc75054cd90d88caf53e10cc9))
- remove console line ([#41](https://github.com/rancher/terraform-provider-file/issues/41)) ([d59cbcd](https://github.com/rancher/terraform-provider-file/commit/d59cbcd61aba8d43de8201e1dea6d0aa8c530e2a))
- remove console log and change count property ([#39](https://github.com/rancher/terraform-provider-file/issues/39)) ([e9ac9a9](https://github.com/rancher/terraform-provider-file/commit/e9ac9a95c3e5a1abe6507ce9f517906a0310cab1))
- remove try ([#31](https://github.com/rancher/terraform-provider-file/issues/31)) ([6e7bc56](https://github.com/rancher/terraform-provider-file/commit/6e7bc56d5366baab8a2376cc687730aa5ee88ae4))
- remove unnecessary data ([#45](https://github.com/rancher/terraform-provider-file/issues/45)) ([f12f1c0](https://github.com/rancher/terraform-provider-file/commit/f12f1c05f50d492692ba8d7d2f8c7e4b7149e864))
- resolve client and protection flaws ([#113](https://github.com/rancher/terraform-provider-file/issues/113)) ([a839769](https://github.com/rancher/terraform-provider-file/commit/a839769d2aafd6217388358d0e8c2f229d5e2b44))
- resolve merge conflicts in backport ([#50](https://github.com/rancher/terraform-provider-file/issues/50)) ([b79b58c](https://github.com/rancher/terraform-provider-file/commit/b79b58c5d4e4d8ca1c1fcba467a290cca0172df9))
- set specific permissions on release workflow ([#55](https://github.com/rancher/terraform-provider-file/issues/55)) ([90d32af](https://github.com/rancher/terraform-provider-file/commit/90d32af4353b7c8f18fa5ef53efa4c601b8557b3))
- tell release please not to skip the release ([#97](https://github.com/rancher/terraform-provider-file/issues/97)) ([3bb1331](https://github.com/rancher/terraform-provider-file/commit/3bb1331374fc2733745eb4e345f9778dff3fb552))
- try setting permissions at job level ([#59](https://github.com/rancher/terraform-provider-file/issues/59)) ([aa51770](https://github.com/rancher/terraform-provider-file/commit/aa517700c1772c027df28ed603b8f9612093a1ee))
- typo in backport pr script ([#117](https://github.com/rancher/terraform-provider-file/issues/117)) ([02c56ea](https://github.com/rancher/terraform-provider-file/commit/02c56ea5ef8aa8a71eaa27a5cb581f2a8529d77e))
- update actions GitHub script and setup go ([#168](https://github.com/rancher/terraform-provider-file/issues/168)) ([4e9fa0c](https://github.com/rancher/terraform-provider-file/commit/4e9fa0cca9e496452c264dacbab1a4dcc47802ee))
- update pull request template ([#22](https://github.com/rancher/terraform-provider-file/issues/22)) ([96b5e8c](https://github.com/rancher/terraform-provider-file/commit/96b5e8c36fafd31c67d29b99ec25662d42b02798))
- use a different context ([#16](https://github.com/rancher/terraform-provider-file/issues/16)) ([55f8f9a](https://github.com/rancher/terraform-provider-file/commit/55f8f9aee6a515d0baeb23c76fe3719c8a4c8587))
- use API directly to query issues ([#37](https://github.com/rancher/terraform-provider-file/issues/37)) ([d63321b](https://github.com/rancher/terraform-provider-file/commit/d63321b3e3b4b533403a3fe2da39e897359fce99))
- Use more advanced release configuration ([#75](https://github.com/rancher/terraform-provider-file/issues/75)) ([5078fda](https://github.com/rancher/terraform-provider-file/commit/5078fdae03a05071796a46b3466f6ee1c6409a6d))
- use new path to attach sub issue ([#9](https://github.com/rancher/terraform-provider-file/issues/9)) ([814c480](https://github.com/rancher/terraform-provider-file/commit/814c480d602f25cdf7f4e14e27a8344d8a245e0b))
- use new search API and handle empty label ([#34](https://github.com/rancher/terraform-provider-file/issues/34)) ([c4dad54](https://github.com/rancher/terraform-provider-file/commit/c4dad54b852a60ec115f2309eaa4bb1c78751912))
- use rest request to get sub issues ([#33](https://github.com/rancher/terraform-provider-file/issues/33)) ([3cb32e0](https://github.com/rancher/terraform-provider-file/commit/3cb32e0d3da37d212979db230de39911a47fa3d4))
- use the API endpoint to attach the sub issue ([#11](https://github.com/rancher/terraform-provider-file/issues/11)) ([7aeb11c](https://github.com/rancher/terraform-provider-file/commit/7aeb11cd143e63a15971df2b4bf1f1b32d979b77))
- use the full payload issue ([#15](https://github.com/rancher/terraform-provider-file/issues/15)) ([7a2ebd9](https://github.com/rancher/terraform-provider-file/commit/7a2ebd955e0166cc4ca3ec285aa904989cc43948))
- use the proper variable name ([#18](https://github.com/rancher/terraform-provider-file/issues/18)) ([3d6c9eb](https://github.com/rancher/terraform-provider-file/commit/3d6c9eb5bbfd3dcbd66023ac16d02b5edf8df556))

### Miscellaneous Chores

- release v1.0.0 ([b7eeb1b](https://github.com/rancher/terraform-provider-file/commit/b7eeb1b2d6620ab5d042c8a8c265b0e8bec1a16f))
- **release:** bumping version number ([#139](https://github.com/rancher/terraform-provider-file/issues/139)) ([6a43cc6](https://github.com/rancher/terraform-provider-file/commit/6a43cc60fce1a61af5fdff2066006b8357a852a0))
