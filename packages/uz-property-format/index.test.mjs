// SPDX-License-Identifier: MIT
import test from 'node:test'
import assert from 'node:assert/strict'
import { formatListing, formatArea, formatPrice } from './index.mjs'

const house = Object.freeze({
  transaction_type: 'sale', property_type: 'house_yard',
  district_name_uz: 'Angren', district_name_ru: 'Ангрен',
  address_uz: '5/4-daha', address_ru: '5/4 квартал',
  rooms: 4, area_sqm: 120, area_sotikh: 2.5,
  price: 36900, currency: 'USD',
})

test('a listing renders in Uzbek and Russian without altering its input', () => {
  assert.equal(formatListing(house), [
    'Sotuv · Hovli uy', 'Angren, 5/4-daha', '4 xona · 120 m² / 2.5 sotix', '$36 900',
  ].join('\n'))
  assert.equal(formatListing(house, 'ru'), [
    'Продажа · Дом', 'Ангрен, 5/4 квартал', '4-комн. · 120 м² / 2,5 сотки', '$36 900',
  ].join('\n'))
})

test('Russian land units handle teens, compound numbers and decimal strings', () => {
  for (const [area, unit] of [
    [1, 'сотка'], [2, 'сотки'], [4, 'сотки'], [5, 'соток'], [11, 'соток'],
    [12, 'соток'], [14, 'соток'], [21, 'сотка'], [23, 'сотки'], [111, 'соток'],
    [112, 'соток'], [114, 'соток'], [125, 'соток'], [101, 'сотка'],
  ]) assert.equal(formatArea({ area_sotikh: area }, 'ru'), area + ' ' + unit)
  assert.equal(formatArea({ area_sotikh: '01.000' }, 'ru'), '1 сотка')
  assert.equal(formatArea({ area_sotikh: '0.25' }, 'ru'), '0,25 сотки')
})

test('no conversion between plot and building sizes', () => {
  assert.equal(formatArea({ area_sqm: 60.25 }), '60.25 m²')
  assert.equal(formatArea({ area_sotikh: '0.000001' }), '0.000001 sotix')
  assert.equal(formatArea({ area_sqm: null }), '')
  assert.equal(formatArea({ area_sqm: 1200, area_sotikh: 20 }, 'ru'), '1 200 м² / 20 соток')
})

test('values are grouped and preserved across both currencies', () => {
  assert.equal(formatPrice(1234567890, 'UZS'), '1 234 567 890 so‘m')
  assert.equal(formatPrice('00123456.70', 'UZS', 'ru'), '123 456,7 сум')
  assert.equal(formatPrice('9007199254740993.19', 'USD'), '$9 007 199 254 740 993.19')
  assert.equal(formatPrice(345.01, 'USD', 'ru'), '$345,01')
  assert.equal(formatPrice(0.05, 'USD'), '$0.05')
})

test('ambiguous and invalid amounts are rejected instead of rounded', () => {
  for (const bad of ['1,250', '1 250', '1e3', '3.333', '', '0.0', -1, 0, NaN, Infinity, 2 ** 53]) {
    assert.throws(() => formatPrice(bad, 'USD'), RangeError)
  }
  assert.throws(() => formatListing({ price: 50 }), RangeError)
  assert.throws(() => formatPrice(50, 'EUR'), RangeError)
  assert.throws(() => formatArea({ area_sotikh: true }), TypeError)
  assert.throws(() => formatArea({ area_sqm: -3 }), RangeError)
})

test('a negotiable price hides internal prices and personal fields', () => {
  const listing = { price_negotiable: true, price: 500, currency: 'USD',
    price_usd: 500, owner_phone: 'private', agent_id: 12, owner_name: 'private' }
  assert.equal(formatListing(listing), 'Narxi kelishiladi')
  assert.equal(formatListing(listing, 'ru'), 'Цена договорная')
  assert.equal(formatListing({ price_usd: 1000, price_uzs: 12000000 }), '')
  assert.throws(() => formatListing({ price_negotiable: 'false' }), TypeError)
})

test('room and floor data never invents a floor or building height', () => {
  const apt = { property_type: 'apartment', transaction_type: 'rent', rooms: 3, floor: 2 }
  assert.equal(formatListing(apt), 'Ijara · Kvartira\n3 xona · 2-qavat')
  assert.equal(formatListing({ ...apt, total_floors: 4 }, 'ru'), 'Аренда · Квартира\n3-комн. · 2/4 этаж')
  assert.equal(formatListing({ total_floors: 4 }), '')
  assert.throws(() => formatListing({ floor: 5, total_floors: 4 }), RangeError)
  assert.throws(() => formatListing({ rooms: 1.5 }), RangeError)
})

test('custom titles, other-language fallback, notes and line breaks', () => {
  const listing = { title_ru: '  ', title_uz: 'Yangi uy', description_uz: 'Keng\n  hovli',
    note_uz: 'Telefon qiling', note_ru: 'Позвоните', price: 100, currency: 'USD' }
  assert.equal(formatListing(listing, 'ru'), 'Yangi uy\nKeng hovli\n$100\nПозвоните')
  assert.equal(formatListing({}), '')
})

test('a district already at the start is not duplicated or matched by substring', () => {
  assert.equal(formatListing({ district_name_ru: 'Ангрен', address_ru: 'АНГРЕН, 5/4' }, 'ru'), 'АНГРЕН, 5/4')
  assert.equal(formatListing({ district_name_uz: 'Angren', address_uz: 'Angren ko‘chasi' }), 'Angren, Angren ko‘chasi')
})

test('unsupported values cannot silently turn into a sale or the wrong language', () => {
  assert.throws(() => formatListing({ transaction_type: 'exchange' }), RangeError)
  assert.throws(() => formatListing({ property_type: 'constructor' }), RangeError)
  assert.throws(() => formatListing({ title_uz: 123 }), TypeError)
  assert.throws(() => formatListing(house, 'en'), RangeError)
  assert.throws(() => formatListing(null), TypeError)
})
