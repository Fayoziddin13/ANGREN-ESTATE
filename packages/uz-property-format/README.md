# uz-property-format

Turn one public property record into Uzbek or Russian text. The module runs in Node.js and browsers with ES modules. It has no dependencies and makes no network requests.

**O‘zbekcha** · Bino maydoni va yer maydoni alohida ko‘rsatiladi. Narx asl valyutada qoladi.

**Русский** · Площадь здания и участка указываются отдельно. Цена сохраняется в исходной валюте.

## Quick start

Copy this directory, including the license, into your project. Save the example as `example.mjs` next to `index.mjs` and run `node example.mjs`.

```js
import { formatListing } from './index.mjs'

const home = {
  transaction_type: 'sale', property_type: 'house_yard',
  district_name_uz: 'Angren', district_name_ru: 'Ангрен',
  address_uz: '5/4-daha', address_ru: '5/4 квартал',
  rooms: 4, area_sqm: 120, area_sotikh: 2.5,
  price: 36900, currency: 'USD',
}

console.log(formatListing(home, 'uz'))
console.log(formatListing(home, 'ru'))
```

```text
Sotuv · Hovli uy
Angren, 5/4-daha
4 xona · 120 m² / 2.5 sotix
$36 900
Продажа · Дом
Ангрен, 5/4 квартал
4-комн. · 120 м² / 2,5 сотки
$36 900
```

## API

All three functions return strings and accept `'uz'` (default) or `'ru'` as the last argument.

| Function | Output |
| --- | --- |
| `formatListing(record, locale)` | A heading, address, details, description, price and note, skipping missing lines |
| `formatArea({ area_sqm, area_sotikh }, locale)` | Building and land measurements in their original units |
| `formatPrice(amount, currency, locale)` | An exact USD or UZS amount, with spaces between digit groups |

The format matches these fields from ANGREN ESTATE. Use only data cleared for publication. The module reads a fixed set of fields, but it cannot remove private information included in a free-text description.

| Optional input | Interpretation |
| --- | --- |
| `transaction_type` | `sale` or `rent` |
| `property_type` | `apartment`, `house_yard`, `new_build`, `land`, `commercial` or `other`. A supplied title takes precedence. |
| `title_*`, `district_name_*`, `address_*`, `description_*`, `note_*` | Replace `*` with `uz` or `ru`. Blank fields fall back to the other language. Each field is collapsed to one line. |
| `rooms`, `floor`, `total_floors` | Positive integers. A total alone does not identify a floor. |
| `area_sqm`, `area_sotikh` | Positive amounts with up to six decimal places. A missing size stays absent. |
| `price`, `currency` | A positive amount with up to two decimal places and an explicit `USD` or `UZS` code. Map a stored price to this pair yourself. |
| `price_negotiable` | Boolean. If true, the agreed-price label replaces the amount. |

Pass decimal amounts as numbers or ungrouped strings such as `'1234.50'`. Use strings for large amounts to avoid JavaScript precision loss. Omit unknown values or use `null` instead of zero. Invalid numbers, unsupported locales and floor inconsistencies throw an error. Render the result with `textContent` or a plain-text message API. It is not escaped HTML.

## Tests and contributions

Run `node --test index.test.mjs` in this directory with Node.js 20 or later. For a formatting bug, include an anonymized input record, the locale and the expected output. Pull requests should include a regression test for the reported case.

[MIT](./LICENSE) covers this directory only. No license for the surrounding application is granted here.
