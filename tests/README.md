# Checkout reliability checks

Run from the repository root with Node 20+ and Python 3. No package install, API key, AWS credentials, payment, supplier order or email is needed.

```sh
node --loader ./tests/aws-loader.mjs --test tests/checkout.test.mjs
node --test tests/shop.test.mjs
python3 -m unittest discover -s tests -p '*_test.py' -v
```

The test loader replaces SES with a stub that refuses delivery without an explicit test handler. Every HTTP request is intercepted; unknown destinations fail the test. All names, addresses and identifiers in fixtures are fictional. The tests execute the actual Lambda handler, supplier request builders, mail builder, storefront script and payment confirmation script. Storefront tests use a small DOM model; they do not establish visual or mobile-browser quality.

## Covered behavior

- Catalog prices and mandatory personalization fees flow from session creation through signed paid events, CJ/Printify order creation and payment verification.
- Invalid bags, sizes, artwork and malformed requests cannot create a checkout session.
- Pending checkout disables controls and prevents duplicate clicks. Network errors, non-JSON responses, timeouts and rejected sessions restore retry controls. Returning from Stripe clears the busy state.
- A browser checkout event is counted only after session creation. The thank-you page requires a Stripe-confirmed payment and clears only the unchanged bag associated with that session.
- Signature verification accepts rotated signing-secret headers and encoded Lambda bodies; rejected/stale events cannot call a provider.
- Both completed and delayed-payment success events require current paid Stripe state. Test payments do not create supplier orders in a live-stage Lambda.
- Sequential replay and process restart use Stripe metadata checkpoints. Calls within one Lambda process coalesce. Separate Lambda instances use the same supplier order number/external ID.
- Provider success followed by response loss, a failed checkpoint write, supplier rejection and buyer-mail failure remain retryable. Known supplier orders are recovered using the same identifier.
- Cancelled CJ orders and mismatched Printify duplicate responses are left for review, without silently creating another order or acknowledging success.
- Reports deduplicate verified live customer payments and exclude test sessions, clicks and supplier creation logs.

## Operational boundary before release

This patch is a review branch. These tests do not deploy either surface.

1. **Backend first:** deploy `server/checkout.mjs` with its existing sibling modules and JSON files to the existing checkout Lambda. It exports `handler`; the original runtime is Node 20 and uses the AWS runtime's SES SDK. Keep the existing Function URL CORS configuration. The new read-only route is `/order-verify`.
2. **Webhook subscription:** confirm that the existing Stripe endpoint receives `checkout.session.completed` and `checkout.session.async_payment_succeeded`. The handler returns an error for unresolved provider or checkpoint failures so Stripe can retry. Review failed delivery records; a persistent catalog/provider error still needs intervention.
3. **Existing configuration:** `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `CJ_API_KEY`, `SITE_URL`, `STAGE`, `PRINTIFY_TOKEN`, `PRINTIFY_SHOP` and the existing SES permissions/configuration. No new cloud resource or environment variable is introduced. `STAGE=live` excludes test-mode sessions from supplier creation.
4. **Static surface:** release the changed `shop.js`, `index.html`, `product.html`, `cart.html` and `thanks.html` together after the backend route is available. The changed pages use script version 24. Keep the earlier personalization/pricing/feed fixes in this PR.
5. **Fulfillment gates remain:** CJ requests explicitly use `payType: 3`, which only creates an order. `server/approve.mjs` remains responsible for the existing owner confirmation, TOTP check (`APPROVE_TOTP_SECRET`) and CJ wallet payment. This patch never calls it. Printify requests do not call `send_to_production`; shop auto-approval settings still apply and must be checked separately. No supplier approval setting is changed.
6. **Operational review:** verify real catalog stock/variant mappings, live webhook delivery, supplier account settings and SES delivery in the authorized release process. Browser visual QA remains separate. The repository contains no deployment workflow or infrastructure definition.

## What the checkpoints mean

`metadata.pd_fulfillment` is one compact JSON value on the existing Stripe Checkout Session. It records the confirmed CJ/Printify order IDs and owner/buyer notification progress. `done` means this creation-and-notification workflow finished; it does **not** mean supplier payment, production, shipment or delivery. `PAID_ORDER` records a Stripe-confirmed customer payment with a hashed order key. `SUPPLIER_ORDERS_CREATED` records the separate supplier creation stage. Neither log includes customer names, addresses, email or a reusable Checkout Session token.

Stripe metadata is **not an atomic lock**. Concurrent calls within one process share work; different Lambda instances rely on provider duplicate semantics for supplier orders. Sequential retries skip completed email stages. SES delivery and a Stripe checkpoint cannot be committed atomically, so concurrent instances or a crash after sending but before checkpointing can send a duplicate confirmation. Exactly-once email delivery is not claimed. An unresolved supplier result returns an error and remains recoverable using the same session identifier.

The report counts unique verified live payment sessions whose signed payment-success event timestamp falls in the selected window. Replaying an older event does not move that payment into a new week. It is not a settled revenue ledger and does not subtract refunds or fees. Late/missing webhook deliveries and logs from before this version can leave the report incomplete.

## Primary API references

- [Stripe Checkout fulfillment](https://docs.stripe.com/checkout/fulfillment): duplicate/concurrent calls, current payment status and asynchronous payment events.
- [CJ Shopping API](https://developers.cjdropshipping.com/en/api/api2/api/shopping.html): Create Order V2 `orderNumber` reuse, explicit create-only `payType: 3`, code `1603003` and Query Order by custom order ID.
- [Printify API](https://developers.printify.com/): duplicate `external_id` returns HTTP 409 with existing `order.id`/`external_id`; orders expose `metadata.shop_order_id`; shop auto-approval settings apply separately from API creation.
