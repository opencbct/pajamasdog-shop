# Paid outfit rendering: deployment and operating notes

## Current state

This is a disabled-by-default backend foundation for the breed-first discovery page. It accepts a dog breed, a pose and exact catalog product variants. It does not accept a pet photo, a custom image URL, a client price, or a video/audio request. No AWS resources, Stripe payments or image generations were created while developing this change.

The new pack preserves the existing **USD $2.99 / 30 pictures** baseline. That price is not a validated margin calculation. An operator must review provider charges, payment fees, retries, taxes, support and applicable digital-product terms before enabling sales. One successfully stored picture spends one picture credit. A definite rendering failure returns that credit; it does **not** automatically refund a Stripe payment.

`STYLE_RENDER_ENABLED=true` and `STYLE_RENDER_REVIEWED=true` are both required, together with complete infrastructure settings and an explicit `STYLE_PAYMENT_MODE`. `GET /style-render/config` loads no AWS SDK and works while disabled. Its `ready` value means the application settings allow the feature; it is not a live health check or evidence that credentials, IAM, billing or provider access have been validated.

## Public interface

The API module exports named `handler`, default `handler`, and `createStyleHandler` for dependency injection. Route the `/style-render` prefix before legacy checkout routes, or use the standalone HTTP API supplied in `infra/style-render.yml`. Do not expose both through different payment environments at the same frontend origin.

| Request | Result |
| --- | --- |
| `GET /style-render/config` | `{enabled,ready,reason,pack:{credits:30,cents:299,currency:"usd"},creditCost:1,purchasePath:"/style-render/pack",maxItems:6,breeds:[{id,name}],poses:[...]}` |
| `POST /style-render/pack`, JSON `{requestId:UUID}` | `{id,url}` for Stripe-hosted checkout. No charge occurs merely by opening a session. |
| `POST /style-render`, bearer pack credential, selection below | HTTP 202 `{jobId,status,statusPath,creditsRemaining,replayed}` |
| `GET /style-render/<jobId>`, same bearer credential | `{jobId,status,createdAt,updatedAt,selection,result,error,creditState,creditsRemaining}` |

The render selection is:

```json
{
  "requestId": "14b5b706-d495-45dc-b6a6-0326dd715555",
  "breed": "bulldog",
  "pose": "sit",
  "items": [{"id": "pd-01", "colorIndex": 0, "size": "M"}]
}
```

This is an interface example, not an instruction to make a paid request. The browser must preserve the UUID until the request outcome is known. Retrying the same UUID and selection retrieves the original job; changing its selection gives HTTP 409. A different intentional picture requires a new UUID. Item order is normalized.

The credential is `Authorization: Bearer <Stripe Checkout session ID>`. Query-string credentials are rejected. The job ID alone never authorizes access. All errors have `{error:{code,message}}`; internal provider or SDK errors are not returned. Status timestamps use Unix milliseconds. `result` is null until success; then it contains a short-lived private image URL and `expiresIn:300`.

The Stripe return URL is `/discover.html?stylepack=1&s={CHECKOUT_SESSION_ID}`. Save this new credential under a **style-specific** local key, remove the query immediately using `history.replaceState`, and never include it in analytics, error reports, links, screenshots or support messages. Do not run third-party analytics before removing it. The frontend must retain its request/job IDs for refresh recovery. Losing the bearer credential requires a separate support ownership check; the system intentionally has no public email-to-pack lookup.

The paid pack uses Stripe metadata `kind=style_pack_v1`, `credits=30`, `pack_cents=299`, `ledger_version=1`. Legacy `kind=pack` sessions are deliberately rejected: the previous AI flow kept credits in process memory, so its remaining credits cannot safely be inferred or shared with this durable ledger. Any migration requires a support review and audited adjustment. The existing AI route is unchanged.

## Selection and provider behavior

The server selects one of 22 existing dog JPEG references under `img/vid/show_<breed>.jpg`: bulldog, maltese, pomeranian, poodle, chihuahua, yorkie, shihtzu, bichon, pug, dachshund, corgi, schnauzer, golden, labrador, shepherd, husky, samoyed, chow, mastiff, bernese, ebulldog and jindo. No MP4 is used. Existing posters can contain clothing; the prompt instructs the model to use their breed/face/fur and replace their clothing. Visual fidelity still needs a separately authorized acceptance review.

Each of at most six products must be an eligible dog product in `products/feed.json` and `server/catalog.json`. Rendering also uses the discovery page's shared `products/style-config.json.excludedProductIds` list, including legacy products with broken variant data. If that policy is missing or malformed, new rendering requests fail before payment verification or credit reservation. The server requires a listed color, listed size and exact catalog variant. For a product with no size choices, the size field is the empty string. A missing non-default color image is rejected instead of substituting another color. Images come from `products/colorimgs.json`, with the feed image allowed only for color index zero. Catalog files must be packaged together from the same reviewed revision.

The worker downloads only these server-selected image paths from `SITE_URL`, verifies image type and byte limits, and sends ordered breed/product references to the existing intended Runway image API. Model, output count and aspect ratio are fixed: `nano_banana_2.1`, one image, `768:1376`. Provider task IDs remain internal. Images are visual previews, not evidence of fit, fulfillment availability or manufacturing accuracy. Clothing checkout remains a separate flow.

The provider's temporary output URL is never returned to the browser. The worker downloads a successful result, writes it under a deterministic key in private S3, and only then marks the job successful. Signed S3 reads last five minutes; stored images expire after 30 days. Job and credit records are retained so an expired image cannot be regenerated or charged through an old request ID.

## Durable accounting and failure recovery

`PACK#<hash>` stores balance and payment-intent identity. `JOB#<opaque ID>` stores selection, state, lease, provider task and result key. Raw Stripe session credentials are not stored. No TTL is configured for these idempotency/accounting records; deleting them would permit replay of an old pack or request.

Reservation is a DynamoDB transaction: create the unique job and decrement available/increment reserved credits together. Conditions prevent spending an empty pack, exceeding three concurrent reservations, or using a blocked pack. After three definite failures, additional generation is paused for support even though failed picture credits were returned. Success and failure settlement also update the job and pack in one transaction. Strongly consistent reads resolve uncertain transaction responses without a second debit.

| Job state | Meaning and credit treatment |
| --- | --- |
| `queued` | Credit reserved; durable job exists before any provider request. |
| `running` | Worker holds a lease or is waiting for its recorded provider task. Credit remains reserved. |
| `succeeded` | Verified image saved privately; one credit moved from reserved to spent. |
| `failed` | Definite failure or unstarted queue expiry; reserved credit returned exactly once. |
| `needs_review` | Provider acceptance/completion cannot safely be determined. Credit remains reserved and the pack is blocked pending review. No second generation is automatically issued. |

An immediate SQS send reduces latency. The job's DynamoDB INSERT stream is a durable outbox, so an API crash after reservation can still dispatch the job. Duplicate deliveries are expected and protected by conditional leases and permanent request IDs. Queued jobs older than 30 minutes fail without a provider submission. Status reads can nudge old queued jobs and expired running leases; they do not generate an image themselves.

Before a new provider submission, the worker rechecks the stored Stripe PaymentIntent: expected mode/currency/amount, successful payment, paid charge, and no full/partial refund or dispute. The API also verifies the completed Checkout session and namespace. A subsequent refund can still race a provider call across the two services; this is not a distributed transaction with Stripe. Separate payment reconciliation remains an operating responsibility.

The worker durably changes phase to `starting` before the chargeable provider request. A crash after that point without a stored provider task ID is ambiguous. Because this integration does not assume a documented provider idempotency mechanism, it stops for review rather than sending a second request. A recorded task is polled on retries. Polling jobs older than 90 minutes also stop for review. The dead-letter consumer returns credits for never-started work and reviews unresolved provider work.

For an alarm, inspect the opaque job ID and its ledger state in authorized operational tools. Never ask a customer to send their bearer token. Do not delete records, reset balances to 30, requeue a `starting`/`needs_review` job as new work, or claim a refund that was not issued. An operator must confirm the provider/payment outcome, retrieve an existing result where possible, and apply a separately reviewed conditional ledger adjustment. No customer-facing administration or automatic cash-refund endpoint is included here.

## Build and infrastructure

The CloudFormation template creates an isolated HTTP API, four Lambda handlers, an encrypted DynamoDB ledger with point-in-time recovery, SQS processing/recovery/outbox queues, private encrypted S3, scoped roles, retained logs and review/queue alarms. It does not change the existing site DNS or production API integration. Queue visibility is 1,800 seconds for 300-second workers, with partial-batch failure responses, a five-receive redrive policy and bounded worker concurrency. S3 and the ledger are retained if the stack is removed.

Build an immutable ZIP in a temporary build directory using Node 22. Include:

- All new `server/style-render*.mjs` and `server/style-worker.mjs` files.
- `server/catalog.json`, `products/feed.json`, `products/colorimgs.json` and `products/style-config.json` at their repository-relative paths.
- A build manifest and lockfile with reviewed, exact AWS SDK v3 package versions, plus installed production dependencies: `@aws-sdk/client-dynamodb`, `@aws-sdk/lib-dynamodb`, `@aws-sdk/client-sqs`, `@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner`, and `@aws-sdk/client-secrets-manager`.

Do not assume Lambda's bundled SDK contains the required presigner version. The repository itself does not gain a root dependency manifest from this change. Preserve the reviewed lockfile with the deployment artifact. The package does not need the image files; the worker reads the selected public assets from the reviewed site origin. Packaging and AWS deployment were not performed in this implementation task.

The stack parameters require an existing private ZIP bucket/key and existing Stripe/Runway Secrets Manager ARNs. A secret may be a raw key or JSON containing `STRIPE_SECRET_KEY`, and `RUNWAY_API_KEY` or `RUNWAYML_API_SECRET`, respectively. The template assumes default Secrets Manager encryption. If secrets use a customer-managed KMS key, add narrowly scoped decrypt permission after review. The API role cannot read the Runway secret; only workers can. Direct `STRIPE_SECRET_KEY` / `RUNWAY_API_KEY` environment values are supported for an existing integration but Secrets Manager is preferred.

For an existing checkout Lambda, copy the API role's required permissions/environment and package these modules/dependencies with the existing source. Retain the existing CORS policy while allowing the Authorization header. Configure workers/outbox against the same table, queue, bucket and payment mode. Never point test and live environments to the same ledger, storage, or secret set. The provided standalone API already restricts CORS to `SiteOrigin` and applies stage throttling.

Use a short stack name so the explicit Lambda names fit AWS's 64-character limit. Attach the optional `AlarmTopicArn` to an already approved notification destination; the template does not create subscriptions. Ensure there is an operator responsible for review alarms and failed outbox deliveries. A silent alarm with no responder is not a complete operating setup.

## Activation gates and validation

1. Keep both enable/review flags false. Validate and review the deployment template and dependency lockfile in the target AWS account. Confirm catalog/asset revision consistency, least-privilege IAM, retention and alarm routing. The local template checks do not prove deployment permissions or quota availability.
2. Create a separate **test-mode** stack and secrets. After authorization for paid-provider testing, exercise a Stripe test checkout, browser refresh/retry, duplicate requests, simulated refund/dispute, outbox recovery, provider failure, S3 failure and ambiguous provider response. A Runway request can incur real provider cost even with a Stripe test payment; it must not run merely because a test-mode stack exists.
3. Review image quality with the actual breed/color combinations, fulfillment selection semantics, digital-product terms and the $2.99/30 operating margin. Confirm support can safely reconcile `needs_review` and old packs.
4. Only then set `OperatorReviewed=true` and `EnableRendering=true` in the chosen environment and point the frontend to it. `ready:true` is necessary but does not replace those checks. Switching either flag off prevents new sales/render starts; existing recorded provider tasks may finish safely and saved results remain accessible while infrastructure settings are retained.

Offline tests use injected dependencies and synthetic bytes only. Run them with:

```sh
node --test tests/style-render.test.mjs tests/style-render-store.test.mjs
```

Coverage includes strict no-upload selection, exact variants/color references, simultaneous last-credit reservations, request replay, conditional DynamoDB commands, Stripe mode/refund/dispute checks, pre-generation payment recheck, private-result sequencing, provider ambiguity, bounded polling, expired leases and dead-letter recovery. These tests do not call Stripe, Runway or AWS, and do not establish real provider compatibility or production readiness.

## Primary references used for the implementation

- [DynamoDB TransactWriteItems](https://docs.aws.amazon.com/amazondynamodb/latest/APIReference/API_TransactWriteItems.html): atomic operations, condition failures, and the limited client-request-token window. Permanent job keys supply long-lived idempotency.
- [Lambda with SQS configuration](https://docs.aws.amazon.com/lambda/latest/dg/services-sqs-configure.html) and [partial-batch error handling](https://docs.aws.amazon.com/lambda/latest/dg/services-sqs-errorhandling.html): visibility timeout, redrive and retry configuration.
- [CloudFormation event source mappings](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-resource-lambda-eventsourcemapping.html) and [Lambda functions](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-resource-lambda-function.html): resource properties and packaged handlers.
- [S3 presigned URLs](https://docs.aws.amazon.com/AmazonS3/latest/userguide/using-presigned-url.html): temporary bearer access to private objects.
- [Stripe Checkout retrieval](https://docs.stripe.com/api/checkout/sessions/retrieve) and [PaymentIntent retrieval](https://docs.stripe.com/api/payment_intents/retrieve): server-side payment validation and expanded charge state.
- [Runway Nano Banana 2.1 image API](https://dev.runwayml.com/learn/nano-banana-2-1-api) and [Runway output storage guidance](https://docs.dev.runwayml.com/assets/outputs/): reference-image requests, task polling and copying expiring outputs to private storage.
