# ANGREN ESTATE

ANGREN ESTATE is a property listing platform for Angren, Uzbekistan. This repository also hosts [**uz-property-format**](./packages/uz-property-format), an open-source JavaScript module for Uzbek and Russian property listings.

## uz-property-format

A seller may describe a house in square metres and the surrounding plot in *sotix*. The formatter keeps those two measurements separate, handles Russian word endings and displays the supplied USD or UZS price without guessing an exchange rate. The output is plain text for websites, catalogues or chat messages.

| Field | Uzbek | Russian |
| --- | --- | --- |
| Property | Sotuv · Hovli uy | Продажа · Дом |
| Floor area and plot | 120 m² / 2.5 sotix | 120 м² / 2,5 сотки |
| Price by agreement | Narxi kelishiladi | Цена договорная |

[Usage and field reference](./packages/uz-property-format/README.md) · [Source](./packages/uz-property-format/index.mjs) · [Tests](./packages/uz-property-format/index.test.mjs)

The module follows the [platform’s listing fields](./src/lib/types.ts) and [localization conventions](./src/lib/propertyFormatters.ts). It runs independently of the application. Copy the module directory and run its tests with Node.js 20 or later. No database, API keys or package installation are needed.

```sh
node --test packages/uz-property-format/index.test.mjs
```

## License scope

The [MIT license](./packages/uz-property-format/LICENSE) applies **only** to the files in `packages/uz-property-format/`. It grants no rights to the rest of the repository, including the website, Telegram bot, branding and data.
