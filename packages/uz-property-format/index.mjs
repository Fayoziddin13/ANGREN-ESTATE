// SPDX-License-Identifier: MIT
// All output is plain text. No HTML, network calls or currency conversion.

const vocabulary = {
  uz: {
    sale: 'Sotuv', rent: 'Ijara', apartment: 'Kvartira', house_yard: 'Hovli uy',
    new_build: 'Yangi bino', land: 'Yer uchastkasi', commercial: 'Tijorat obyekti',
    other: 'Boshqa', sqm: 'm²', currency: 'so‘m', negotiable: 'Narxi kelishiladi',
  },
  ru: {
    sale: 'Продажа', rent: 'Аренда', apartment: 'Квартира', house_yard: 'Дом',
    new_build: 'Новостройка', land: 'Земельный участок', commercial: 'Коммерческий объект',
    other: 'Другое', sqm: 'м²', currency: 'сум', negotiable: 'Цена договорная',
  },
}

function words(locale) {
  if (locale !== 'uz' && locale !== 'ru') throw new RangeError('Expected uz or ru')
  return vocabulary[locale]
}

function label(key, allowed, dict) {
  if (key == null) return ''
  if (!allowed.includes(key)) throw new RangeError('Unknown listing category or transaction')
  return dict[key]
}

// Preserve decimal values without rounding a small plot or a monetary amount.
// Requiring ungrouped input avoids guessing whether "1,250" is 1.25 or 1250.
function decimal(value, places, locale) {
  if (typeof value !== 'string' && typeof value !== 'number') {
    throw new TypeError('Expected a positive number or an ungrouped decimal string')
  }
  if (typeof value === 'number' && value > Number.MAX_SAFE_INTEGER) {
    throw new RangeError('Pass large amounts as strings')
  }
  const text = String(value).trim()
  if (!/^[0-9]+(?:\.[0-9]+)?$/.test(text) || !/[1-9]/.test(text)) {
    throw new RangeError('Expected a positive ungrouped decimal with a decimal point')
  }
  const [whole, rawFraction = ''] = text.split('.')
  const fraction = rawFraction.replace(/0+$/, '')
  if (fraction.length > places) throw new RangeError('Too many decimal places')
  const digits = whole.replace(/^0+(?=\d)/, '')
  const first = digits.length % 3 || 3
  let grouped = digits.slice(0, first)
  for (let i = first; i < digits.length; i += 3) grouped += ' ' + digits.slice(i, i + 3)
  const suffix = fraction ? (locale === 'ru' ? ',' : '.') + fraction : ''
  return { text: grouped + suffix, lastTwo: Number(digits.slice(-2)), fractional: !!fraction }
}

function sotixUnit(n, locale) {
  if (locale === 'uz') return 'sotix'
  if (n.fractional) return 'сотки'
  if (n.lastTwo >= 11 && n.lastTwo <= 14) return 'соток'
  const last = n.lastTwo % 10
  if (last === 1) return 'сотка'
  return last >= 2 && last <= 4 ? 'сотки' : 'соток'
}

/** Building and land sizes are independent. Neither value is inferred from the other. */
export function formatArea({ area_sqm, area_sotikh }, locale = 'uz') {
  const dict = words(locale)
  const parts = []
  if (area_sqm != null) parts.push(decimal(area_sqm, 6, locale).text + ' ' + dict.sqm)
  if (area_sotikh != null) {
    const plot = decimal(area_sotikh, 6, locale)
    parts.push(plot.text + ' ' + sotixUnit(plot, locale))
  }
  return parts.join(' / ')
}

/** An explicit amount requires its original currency. Never infer an exchange rate. */
export function formatPrice(amount, currency, locale = 'uz') {
  const dict = words(locale)
  if (currency !== 'USD' && currency !== 'UZS') throw new RangeError('Expected USD or UZS')
  const value = decimal(amount, 2, locale).text
  return currency === 'USD' ? '$' + value : value + ' ' + dict.currency
}

function localized(item, field, locale) {
  for (const lang of [locale, locale === 'uz' ? 'ru' : 'uz']) {
    const raw = item[field + '_' + lang]
    if (raw == null) continue
    if (typeof raw !== 'string') throw new TypeError(field + ' must be text')
    const text = raw.trim().replace(/\s+/gu, ' ')
    if (text) return text
  }
  return ''
}

function formatAddress(item, locale) {
  const district = localized(item, 'district_name', locale)
  const address = localized(item, 'address', locale)
  if (!district || !address) return district || address
  const firstPart = address.split(',')[0].trim().toLowerCase()
  return firstPart === district.toLowerCase() ? address : district + ', ' + address
}

function roomsAndFloor(item, locale) {
  const { rooms, floor, total_floors: total } = item
  for (const count of [rooms, floor, total]) {
    if (count != null && (!Number.isSafeInteger(count) || count < 1)) {
      throw new RangeError('Rooms and floors must be positive integers')
    }
  }
  if (floor != null && total != null && floor > total) throw new RangeError('Floor exceeds total floors')
  const ru = locale === 'ru'
  const parts = []
  if (rooms != null) parts.push(rooms + (ru ? '-комн.' : ' xona'))
  if (floor != null) {
    const number = total == null ? String(floor) : floor + '/' + total
    const unit = total == null ? '-qavat' : ' qavat'
    parts.push(number + (ru ? ' этаж' : unit))
  }
  return parts
}

/** Format a public projection of a listing. Only the documented keys are read. */
export function formatListing(item, locale = 'uz') {
  const dict = words(locale)
  if (!item || typeof item !== 'object' || Array.isArray(item)) throw new TypeError('Expected a listing')
  const transaction = label(item.transaction_type, ['sale', 'rent'], dict)
  const title = localized(item, 'title', locale) || label(item.property_type,
    ['apartment', 'house_yard', 'new_build', 'land', 'commercial', 'other'], dict)
  const details = [...roomsAndFloor(item, locale), formatArea(item, locale)]
  if (item.price_negotiable != null && typeof item.price_negotiable !== 'boolean') {
    throw new TypeError('price_negotiable must be a boolean')
  }
  const price = item.price_negotiable ? dict.negotiable
    : item.price == null ? '' : formatPrice(item.price, item.currency, locale)
  return [
    [transaction, title].filter(Boolean).join(' · '),
    formatAddress(item, locale),
    details.filter(Boolean).join(' · '),
    localized(item, 'description', locale),
    price,
    localized(item, 'note', locale),
  ].filter(Boolean).join('\n')
}
