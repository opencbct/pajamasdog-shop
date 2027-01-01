# PajamasDog style discovery data contract

## Scope and source

`style-core.mjs` is a pure ES module usable in modern browsers and Node. It makes no network, model, payment, supplier, analytics, or storage calls. All data comes from the supplied catalog and configuration. The UI owns loading, presentation, and local preference storage.

The initial data source is `opencbct/pajamasdog-shop` commit `65f9a3c47c04a1207633addf12259079a46ce3f4`: `products/feed.json`, `products/prices.json`, `products/colorimgs.json`, and a sanitized snapshot derived from `server/catalog.json`. The original files are unchanged. The snapshot omits supplier IDs, variant IDs, credentials, and order/customer data.

`products/style-config.json` contains a sanitized active direct-dog variant snapshot. Its `excludedProductIds` preserves the 16 existing `shop.js` BROKEN IDs, and exclusions override both snapshot and price-map fallbacks. The public feed has a duplicate ID; normalization retains the first occurrence. Explicit cat records and clearly cat-only categories are excluded from dog discovery. Shared dog/cat accessories remain eligible for browsing. The 22 dog breed choices use the existing `img/vid/show_<id>.jpg` and `.mp4` assets. A breed changes the model/display preference; it never establishes the buyer's dog's measurements or product fit.

## Load and normalize

```js
import {
  DOG_BREEDS, createCatalog, validChoices, quoteSelection,
  assetURL, partnerLink, shippingEligibility,
  parseStyleIntent, searchCatalog,
  normalizePreferences, toggleFavorite,
  preferencesFromJSON, preferencesToJSON,
} from './style-core.mjs';

const products = createCatalog({
  feed, prices, colorImages, config,
  baseURL: config.assetBaseURL,
});
```

`baseURL` defaults to the configured `assetBaseURL`, then `https://pajamasdog.com/`. This lets a sparse local preview use existing deployed assets. `assetURL(path, baseURL)` returns a safe absolute image/video URL or `null`; it excludes active-data URLs, credentials, protocol-relative URLs, and non-image/video extensions. Local HTTP is allowed only on loopback hosts.

Each normalized product contains:

| Field | Meaning |
| --- | --- |
| `id`, `source`, `category`, `name`, `note`, `tags`, `pet` | Supplied catalog identity and text. |
| `image`, `imageSource` | Resolved base image and optional supplier image-source URL. Image source is never a purchase URL. |
| `colors` | Ordered `{index,label,catalogLabel}` values. Public labels can differ from backend keys. |
| `sizes` | Product-level size list; use `validChoices` for the selected color. |
| `variants` | Only supported `{key,colorIndex,catalogColor,colorLabel,size,priceCents,image,imageIsColorSpecific}` combinations. |
| `priceCents`, `currency` | Minimum mapped base price and its currency. Unknown external prices stay `null`. |
| `customRequired`, `customFeeCents` | Mandatory personalization status and fee. |
| `matchKind` | `catalog_product`, `similar_style`, `search`, or `unverified`. |
| `variantEvidence` | `catalog_snapshot`, `price_variant_map`, or `missing`. |
| `quality` | Explicit review status, approval flag, timestamp and primary-source evidence. Default unreviewed. |
| `raw` | Original public record for integration. Its `pop` value is not a ranking or trend signal. |

The module uses `config.variantCatalog` as the available-combination map. Existing `prices.json` values update matching keys; a snapshot price is the fallback. If neither source proves a combination, normalization never constructs the Cartesian product of color and size lists.

## Exact selection and quotation

```js
const choices = validChoices(product, { colorIndex: 1 });
// { colors:[{index,label,catalogLabel,available}],
//   sizes:[{value,available}], variants:[...] }

const quote = quoteSelection(product, {
  colorIndex: 1, size: 'XL', quantity: 1,
});
```

`available` means the combination exists in the static catalog. It is not a live warehouse quantity or inventory check. `quoteSelection` accepts only direct products, existing color/size combinations, and integer quantities from one to five. It returns:

```js
{
  ok: true,
  errors: [],
  selection: {
    productId: 'cj-37931520', colorIndex: 1, size: 'XL', quantity: 1,
    variantKey: 'BrownW-XL', colorLabel: 'Brownw'
  },
  unitPriceCents: 3899,
  customFeeCents: 0,
  totalCents: 3899,
  currency: 'USD',
  image: 'https://pajamasdog.com/img/cj/c/cj-37931520_1.webp',
  imageIsColorSpecific: true,
  requiresCustomization: false,
  availabilitySource: 'catalog_snapshot',
  inventoryCheckedAt: null,
  checkoutItem: {id:'cj-37931520',c:1,size:'XL',qty:1}
}
```

The illustration's image path is present in the supplied color-image mapping when that item has a mapped color image. Callers should use the returned `image` and `imageIsColorSpecific` values instead of constructing paths.

An invalid quote returns `ok:false`, explanatory `errors`, null amounts and `checkoutItem:null`. The plaid sweater is a required regression fixture: BrownC supports XS/S/M; BrownW supports L/XL/2XL. BrownW-S and BrownC-XL must remain rejected.

Prices are integer hundredths of the currency used by the current USD catalog. Required custom fees are included per quantity. For example, the hoodie XL costs 6,999 cents plus 999 cents for its required name, totaling 7,998 cents. Unknown customization fees prevent quotation.

The existing checkout interface uses `c` for the color index. Do not send the public display label as the backend key. `quoteSelection` does not generate a print design or initiate checkout. A customizable item must still collect the name and design through the existing customization flow. The server remains authoritative for final prices and supplier variants.

## Retailer links and shipping eligibility

```js
const shipping = shippingEligibility(product, {
  region: 'US', config, now: Date.now(),
  selection: {colorIndex: 1, size: 'XL'}, // optional, required for variant comparisons
});
const link = partnerLink(product, {
  region: 'US', config, now: Date.now(),
  selection: {colorIndex: 1, size: 'XL'},
  offerId: 'optional-configured-offer-id',
});
```

`shippingEligibility` returns `{eligible,mode,reason,offers}` with mode `direct`, `partner`, `external`, or `unknown`.

- Existing direct checkout accepts US and Canada. Changing a configuration country list alone does not extend this checkout capability.
- Additional countries require a fresh configured retailer offer explicitly covering the country.
- An ordinary Amazon URL is a usable outbound candidate, not evidence of delivery availability. Such candidates have `regionalMatch:false`, `verifiedAt:null`, and unknown price/shipping amounts.
- No country is inferred from visitor language, browser time zone, breed, image, merchant name, or URL domain.
- A configured offer can be reviewed as a product-level offer without a selection. For comparison, pass the selected `colorIndex` and `size`. A direct product's offer is then retained only if its `variantKey` matches. Check `variantMatched:true` before presenting merchant prices as quotes for the same item.

`partnerLink` returns a verified configured offer or a safe existing Amazon candidate. It permits only HTTPS, no credentials, no nonstandard port, and an exact allowed hostname. Existing Amazon candidates use the actual ASIN or existing search/store URL and the existing `pajamasdog-20` tag. It rejects arbitrary Amazon redirect endpoints and lookalike hosts. An `offerId` selects that exact current offer or returns `null`.

Photo/link meanings:

| `matchKind` | Appropriate presentation |
| --- | --- |
| `exact_product` | A configured verified match; confirm the selected variant for price comparison. |
| `similar_style` | Similar styling; the picture is not verified as the linked product. |
| `search` | Browse retailer search results. |
| `store` | Browse a retailer brand/store page. |
| `unverified` | A listing candidate whose photo/product match has not been established. |

`look:true` stays `similar_style` even when an offer claims an exact product, unless the offer explicitly records `imageMatchVerified:true`. Absence of `look:true` does not itself prove an exact photo match.

`config.retailerDirectories` holds the existing Amazon, Coupang, Naver, and CJ search templates. Their relationship is `retailer_search`, their regions are `null`, and their verification timestamps are `null`. They are navigation doors, not approved partnership or delivery claims. No new regional retailer URL has been invented.

## Configuration schema and refresh obligations

The initial `partnerOffers` and `trendSignals` arrays are empty. Do not fill them with sample merchant promises in production. A verified offer record has this shape (values below are a schema illustration, not an active offer):

```json
{
  "id": "merchant-product-variant-region",
  "productId": "existing-public-product-id",
  "variantKey": "exact-existing-catalog-key",
  "merchant": "Verified merchant name",
  "productUrl": "https://merchant.example/product",
  "regions": ["US"],
  "currency": "USD",
  "priceCents": 3499,
  "shipping": {"costCents": 500, "minDays": 4, "maxDays": 8},
  "matchKind": "exact_product",
  "imageMatchVerified": true,
  "verifiedAt": "2027-01-01T12:00:00Z",
  "expiresAt": "2027-01-02T12:00:00Z"
}
```

An offer must have a product ID, merchant, safe product URL, explicit region/currency, verification time, and expiry time. The hostname must appear in `allowedMerchantHosts`. `verifiedAt` cannot be in the future; `expiresAt` must be later than both verification and the current time. The record also expires after `partnerOfferFreshnessHours` (default 168). Missing price, shipping cost, or delivery range remains unknown. Never replace unknown values with zero/free.

Multiple offers may cover the same product and region. Their currencies remain separate. The module does not perform currency conversion or assert that cross-currency totals are comparable. A comparison UI must group by currency and exact variant, then include known merchant shipping costs. Future zero-decimal currency feeds require an explicit minor-unit adapter before calling fields named `priceCents`.

The initial direct-shipping `policy` records existing published text: free shipping, dispatch in one to three days, US seven to 12 days, Canada seven to 15 days. Its `isLiveEstimate` is false. There is no current delivery quote API, expedited choice, or live inventory timestamp. The interface must identify this as policy guidance instead of an address-specific arrival promise.

Refresh `variantCatalog`, prices, color images, and source metadata together. Never derive stock from an image, copied product name, stale shopping export, or static `pop` value. Add an offer only after a real provider response or reviewed source establishes its product/variant, destination, currency, price and validity.

## Style intent and searching

```js
const intent = parseStyleIntent('말티즈 핑크 잠옷 35달러 이하');
// breedIds:['maltese'], colors:['pink'], categories:['pajamas'],
// budget:{maxCents:3500,minCents:null,currency:'USD'}

const page = searchCatalog(products, {
  query: 'Maltese pink pajamas under $35',
  region: 'US', config,
  preferences,
  offset: 0, limit: 12,
});
```

The parser is deterministic English/Korean keyword matching. It is not an LLM or a remote style API. It recognizes breed, color, product category, style words, and explicit budget phrases. It does not infer personal fit, current popularity, or current trends. Breed words set a display preference and do not filter products by predicted fit. Unknown phrases use visible catalog text matching.

Categories include `pajamas`, `clothing`, `sweater`, `coat`, `hoodie`, `dress`, `acc`, `harness`, `leash`, `collar`, `bandana`, `hat`, `socks`, `toy`, `bowl`, `carrier`, `blanket`, and `matching`; search also understands group filters `layers`, `walkwear`, and `accessories`. The source's broad `cat:pajamas` is not treated as proof that every dress or coat is sleepwear.

`searchCatalog` returns `{items,total,nextOffset,hasMore,intent,matchingMethod}`. Products in `items` additionally carry `matchScore`, `matchedColorIndices`, and `matchedPriceCents`. Use matching color indices to preselect an actual color, then quote an actual size. Budgets include required personalization fees and compare only the same currency. Unknown external prices do not satisfy a budget filter.

Optional search controls include `categories`, `colors`, `styles`, `budget`, `destination:'all'|'direct'|'partner'`, `favoritesOnly`, `eligibleOnly`, and `verifiedAfter`. `verifiedAfter` accepts only the real timestamps of current configured offers. It never reads static popularity counts. Ordinary external candidates are not silently removed solely because a region has no verified offer; the UI can present the retailer destination with the appropriate uncertainty.

Paging is deterministic, distinct and finite. The module never repeats products to simulate an endless catalog. Once exhausted, `hasMore:false` and `nextOffset:null` let the UI show the actual end or invite another filter. For a stable paging session, use the same catalog, filters and preference state.

## Documented quality gate

The latest quality requirement covers design, materials, service and brand. No supplied catalog item has been certified by this implementation. The default `config.qualityPolicy.mode` is `review_preview`; `qualityReviews` is empty and every item starts `unreviewed`. Preview UI must describe the catalog as awaiting review, without calling every product premium, approved or curated. Rejected records are always excluded.

Set `qualityMode:'reviewed_only'` in `searchCatalog`, or set that mode in `config.qualityPolicy`, to show only approved products. Use `requireQualityApproval:true` in `quoteSelection` when a commerce entry point must require this gate. This opt-in avoids silently emptying an already-running preview while the interface and reviewed catalog are coordinated.

A `qualityReviews` entry requires `productId`, `status`, `reviewedAt`, `expiresAt` and an `evidence` array. Approval requires a current review and primary-source evidence for **each** of `design`, `materials`, `service` and `brand`. Each evidence entry contains `{criterion,url,sourceType:'primary',note}`. `approved` without complete current evidence becomes `needs_review`. The module validates the record shape and URL safety; it does not itself research or judge the source. The reviewer/import pipeline is responsible for evaluating whether the evidence justifies approval.

No price threshold, store count, static popularity field, affiliate status or retailer name can approve product quality. Source URLs and review dates must describe real reviewed evidence, not placeholders. The illustrative manufacturer domain used in unit tests never enters the default configuration.

## Favorites and preference persistence

```js
const state = preferencesFromJSON(localStorage.getItem('pd:style:v1'));
const next = toggleFavorite(state, product.id);
localStorage.setItem('pd:style:v1', preferencesToJSON(next));
```

The module itself does not call `localStorage`. Its normalized state is:

```js
{
  version:1, favorites:[], breedId:'', region:'', currency:'USD',
  query:'', categories:[], colors:[], styles:[], budget:null,
  destination:'all'
}
```

Favorites are distinct and capped at 500 IDs. Unknown IDs are retained so temporary catalog removal does not erase a saved preference. A malformed JSON value returns a safe empty state. Unknown fields, payment tokens, session IDs and customer data are not persisted. `toggleFavorite` returns a new object without mutating the original.

## Tests

Run `node --test tests/style-core.test.mjs`. Tests use the supplied real catalog for the partial-color-size sweater, fixed-price product mapping, display/backend color-label differences, mandatory custom fees, Korean/English filtering, dog-only discovery, safe retailer links, explicit regional offers and freshness, selected-variant comparisons, distinct paging, and preference round trips. No test calls an external API or creates an order.
