# Weekly Style Club: implementation and activation

The implementation is disabled by default. No infrastructure has been provisioned, no address has been subscribed, and no email has been sent during development. `marketing/weekly-campaign.json` is an empty draft. It cannot send. There is no existing audience import, outreach operation, or automatic product-approval operation.

## Routes and integration

`server/style-club.mjs` exports `handler`, `weekly`, `createStyleClubHandler`, and `createWeeklyClubHandler`.

| Request | Result |
| --- | --- |
| `GET /style-club/config` | `{ "enabled": false, "frequency": "weekly" }` until all required settings exist and the feature is explicitly enabled. No AWS SDK initialization. |
| `POST /style-club/join` | JSON `{email, consent:true, breed, region, source:"discover", hp:""}`. A valid request returns HTTP 202 `{ok:true,status:"pending_confirmation"}`. This is deliberately generic; it does not assert delivery or reveal existing membership. |
| `GET /style-club/confirm?token=...` | An HTML page with a visible confirmation button. GET never mutates subscription state or initializes AWS clients. |
| `POST /style-club/confirm` | Form `{token,confirm:"yes"}`, or JSON `{token,confirm:true}`. A one-time explicit confirmation creates/updates the SES topic preference and records durable consent. |

Route the `/style-club` prefix to `handler(event)` before legacy checkout routing. Route an event with **both** `source: "pajamasdog.style-club"` and `detail-type: "PajamasDog Weekly Style Club"` to `weekly(event, context)`, before the existing tracking schedule branch. Campaign content is read from the packaged fixed path; event payloads cannot select arbitrary content or files.

The signup checkbox must start unchecked and communicate the meaning of consent version `weekly-style-v1`:

> I agree to receive one PajamasDog email each week with new arrivals, recommended looks, and member perks. I can unsubscribe at any time.

A faithful Korean translation is supported by the UI. Breed is a model preference, not a sizing prediction. Region determines which reviewed product links can appear. Blank regions receive no product campaign until a region is recorded through a new confirmed signup.

## Required deployment settings

| Environment variable | Requirement |
| --- | --- |
| `STYLE_CLUB_ENABLED` | Must be exactly `true` to accept subscriptions or dispatch campaigns. Default off. |
| `STYLE_CLUB_FROM_EMAIL` | Actual SES-verified sender email. No old company identity is substituted. |
| `STYLE_CLUB_POSTAL_ADDRESS` | Actual current legal mailing address for the sender. No address is guessed or copied from the closed entity. |
| `STYLE_CLUB_API_BASE_URL` | HTTPS origin of the API handling `/style-club/confirm`, with no path or query. Confirmation emails point here. |
| `STYLE_CLUB_SITE_URL` | HTTPS storefront origin. Falls back to existing `SITE_URL`, then `https://pajamasdog.com`. |
| `STYLE_CLUB_TABLE` | DynamoDB table produced by the template. |
| `STYLE_CLUB_CONTACT_LIST` | Dedicated SES contact list produced by the template, in the sender's AWS region. |
| `STYLE_CLUB_TOPIC` | `weekly-style`, unless a separately reviewed dedicated list uses a different topic. |
| `STYLE_CLUB_HASH_SECRET_ARN` | Secrets Manager ARN from the template; its generated secret has no default public value. |
| `STYLE_CLUB_HASH_SECRET` | Optional direct secret for isolated deployment/testing, minimum 32 characters; use the ARN in production. Never put this in the public web config. |
| `STYLE_CLUB_SES_CONFIGURATION_SET` | Optional existing SES configuration set for accepted/delivery/bounce/complaint monitoring. If used, grant any additional configuration-set resource permission required by that deployment. |

The feature requires sender and address configuration even if a campaign is still a draft. These are deployment prerequisites, not a request to reuse the old legal entity. Keep the feature off while the current TradesPeoples sender details are being verified.

## Package and infrastructure

Include the following in the Lambda ZIP/bundle:

- All `server/style-club*.mjs`, `style-core.mjs`, `marketing/weekly-campaign.json`.
- `products/feed.json`, `products/prices.json`, `products/colorimgs.json`, and `products/style-config.json` at their repository-relative paths.
- AWS SDK v3 packages `@aws-sdk/client-sesv2`, `@aws-sdk/client-dynamodb`, `@aws-sdk/lib-dynamodb`, and `@aws-sdk/client-secrets-manager`, pinned through the deployment package/lockfile. The current root package includes these packages at `3.1200.0` and requires Node 22 or newer. Do not assume a particular runtime-bundled SDK version supports every command.

The SDK imports are lazy. Merely importing the route module or reading disabled public configuration makes no AWS call. SES uses `maxAttempts: 1`; provider mutation ambiguity is resolved by holding the operation, not by automatic send retries.

`infra/style-club.yml` is a CloudFormation template for a retained, encrypted DynamoDB table with point-in-time recovery, a retained SES contact list with an `OPT_OUT` default, a generated HMAC secret, scoped permissions on the existing Lambda role, and disabled schedules. It does not create a sender identity, alter the existing Lambda environment/code, provision a mailing address, or send email. Its required parameters identify the existing Lambda, role, and verified sender. Actual activation must also set the environment above.

The default weekly trigger is Tuesday 16:00 UTC. Set the campaign's `validFrom` to the intended send time. The hourly recovery trigger resumes an interrupted or bounded campaign; it also skips drafts, future/expired campaigns and completed campaigns. Both rules are disabled unless `EnableSchedules=true`. Recovery may start a newly approved campaign once its `validFrom` is reached, so that timestamp is the send embargo. It is not a second weekly mailing. A UTC week is Monday through Sunday; the ledger permits only one immutable campaign in that week.

Configure the API/CloudFront CORS policy for the actual storefront origin and JSON POST. The route adds an allow-origin header only for configured site/API origins and rejects mismatched POST origins. A native/server client with no Origin still needs consent and an unguessable confirmation token. Do not enable request-body, query-string, or full-event logs on these routes: the GET confirmation URL necessarily contains a bearer token. The code's audit logger allows only aggregate event names, reviewed campaign IDs and counts.

## Consent, rate limits, and unsubscribe behavior

Addresses are normalized to lowercase. Record keys and rate identities use HMAC-SHA256 with a private stable secret; only an opaque token hash is stored, never the raw confirmation token. Tokens contain 32 random bytes and expire after 24 hours. Pending records have a seven-day TTL; rate records expire after their bucket and a further day. Subscriber/consent records have no automatic TTL so that consent and opt-out reconciliation remain durable. Define the live retention/deletion process alongside the published privacy policy before activation. Rotating the HMAC secret requires a key migration; replacing it without migration would disconnect subscriber records.

An explicit POST records the consent action and blocks that subscriber's previous eligibility atomically **before** calling SES. The final transaction records completed consent and enables the subscriber. This protects both new subscribers and re-subscriptions when a preference update or its checkpoint has an uncertain result. A used confirmation token cannot re-enable an address after it unsubscribes. A new opt-in requires a fresh signup and a new explicit confirmation.

Rate limits are durable per IP (10 signup attempts/hour), address (3/day), global signup flow (500/day), and confirmation IP (30/hour). Duplicate pending requests return the same generic response and do not resend the confirmation. A nonempty honeypot returns that response without AWS initialization, storage writes, or email. These limits are deliberately conservative defaults; adjust only alongside the sender's SES quota and observed signup traffic.

The SES list is authoritative for current unsubscribe preferences. Weekly sending requires both a durable confirmed subscriber and an explicit topic `OPT_IN`; inherited defaults and imported SES-only addresses do not qualify. `ListContacts` uses `FilteredStatus: OPT_IN` and `UseDefaultIfPreferenceUnavailable: false`, and each listed contact is read again immediately before a send claim. Every marketing email is sent to one recipient with `ListManagementOptions` and one unsubscribe placeholder in each HTML/text alternative, two total. SES then manages unsubscribe links, headers, and preference enforcement. Confirmation email is transactional and contains only the requested confirmation.

On an already existing contact, SES `UpdateContact` receives the complete preference array. Other explicit preferences are preserved, except that a prior global unsubscribe keeps every other topic opted out when the weekly topic is newly confirmed. The dedicated list must have opt-out defaults for every topic. No runtime list creation or default-topic subscription is performed.

## Campaign contract

The draft JSON is intentionally empty. Do not change `status` to `approved` until the content, exact product facts, quality evidence, price, region coverage, and any perk terms have been reviewed. Review is a real editorial operation; the code does not infer quality from price, popularity, brand names or attractive photography.

An approved campaign uses these fields:

```json
{
  "schemaVersion": 1,
  "id": "unique-reviewed-weekly-id",
  "status": "approved",
  "weekOf": "YYYY-MM-DD (the Monday in UTC)",
  "approvedAt": "ISO timestamp",
  "approvedBy": "actual reviewer identity or internal reference",
  "validFrom": "ISO timestamp",
  "validUntil": "ISO timestamp",
  "subject": "Reviewed subject",
  "intro": "Reviewed introduction",
  "items": [{
    "productId": "real catalog ID",
    "variantKey": "exact backend or verified merchant variant key",
    "colorIndex": 0,
    "size": "actual size",
    "priceCents": 0,
    "currency": "USD",
    "regions": ["US"],
    "section": "recommended_looks",
    "verifiedAt": "ISO timestamp",
    "expiresAt": "ISO timestamp",
    "evidenceURL": "https://actual-primary-source/product"
  }],
  "perks": []
}
```

This is a schema illustration with placeholders, not usable campaign data. One to eight distinct exact variants are allowed. Direct product prices must equal the selected variant plus any required customization fee, in integer hundredths of the named currency, without currency conversion. Direct regions remain US/CA. An external item also needs `offerId` for a current configured offer whose exact product match, actual variant, price/currency, URL, and regional coverage all agree. `look:true` images cannot silently become an exact match; the existing offer verifier requires explicit image-match evidence. Newsletter links do not reserve inventory or promise delivery.

Every product must pass the current four-criterion quality review in `products/style-config.json` (design, materials, service, brand). Each campaign item also needs a variant check within seven days and an expiry no more than seven days after that check. `new_arrivals` additionally requires a real `arrivedAt` timestamp within the last week; absent arrival dates remain `recommended_looks`. Expiry, an excluded catalog record, a changed price/variant, a missing quality approval, or unsupported region causes the campaign to be skipped as a whole. A product is omitted for a recipient whose chosen region is not covered; no eligible products means no message to that recipient.

Up to three perks may be included. Each needs `title`, `description`, `url`, `regions`, `verifiedAt`, `expiresAt`, and `evidenceURL` for real current terms. No starter discount, commission rate, member entitlement or partnership is invented. Text is escaped into the email; arbitrary campaign HTML is not accepted.

## Dispatch durability and review

The table uses `TOKEN#`, `REQUEST#`, `SUBSCRIBER#`, `CONSENT_ACTION#`, `CONSENT#`, `RATE#`, `WEEK#`, `CAMPAIGN#`, and `DELIVERY#` records. The campaign and its weekly slot are created transactionally. Content is frozen by a hash; using another ID or changing approved content within that week cannot silently start another mailing.

Each invocation attempts at most 200 new recipients and 20 SES pages, keeps a 15-minute campaign lease, and stops with at least 10 seconds of Lambda runtime remaining. The durable list cursor advances after complete pages. A partial page is reread later, with recipient claims preventing repeated sends. SES contact pagination is not an audience snapshot; contacts added during/after a completed campaign are eligible for a later campaign. The hourly recovery rule handles interrupted progress. A completed campaign is not reopened automatically.

An immutable recipient claim precedes the SES call. A successful SES `MessageId` records **accepted**, not delivered. Unknown provider acceptance, a failed acceptance checkpoint, or a crashed invocation leaving a `sending` claim is held for review; later runs do not resend it. Review uses the protected ledger and SES delivery/complaint events, not raw error logs. Never delete the claim merely to retry. This is conservative duplicate prevention, **not an exactly-once delivery guarantee**; a message may be omitted when the outcome cannot be established. Campaign, week and recipient ledgers retain a 400-day TTL. A campaign's much shorter validity period also prevents later replay.

Review confirmation operations marked `needs_review` or left `confirming` before changing eligibility. A successful consent action is retained separately from the short-lived pending token. An accepted SES preference update with a failed final checkpoint cannot be repaired by replaying the token. Reconcile against the stored affirmative action and current SES preferences; never override a later unsubscribe.

## Verification and remaining production checks

Run `node --test tests/style-club.test.mjs`. Tests inject an in-memory store and mailer and block fetch, HTTP, HTTPS, TCP and TLS network paths. They cover scanner-safe GETs, explicit consent, expiry, durable duplicate/rate behavior, one-time confirmation, unsubscribed users, uncertain sends/checkpoints, exact catalog validation, pagination, concurrent campaign claims, SES command contracts and escaping. They do not substitute for a staging AWS integration check of IAM, sender verification, quotas, list creation, or delivery-event wiring.

Before real activation, verify the current sender/legal address, SES production access and Easy DKIM, contact-list/topic defaults, actual API CORS/HTTPS, current privacy/retention notice, bounce/complaint handling and suppression, one controlled end-to-end confirmation/unsubscribe flow, and a genuinely approved campaign. These are deployment prerequisites; no live integration test has been run here.

Primary implementation references: [SES subscription management](https://docs.aws.amazon.com/ses/latest/dg/sending-email-subscription-management.html), [SES contact lists](https://docs.aws.amazon.com/ses/latest/dg/sending-email-list-management.html), [ListContacts](https://docs.aws.amazon.com/ses/latest/APIReference-V2/API_ListContacts.html), [UpdateContact](https://docs.aws.amazon.com/ses/latest/APIReference-V2/API_UpdateContact.html), [CloudFormation ContactList](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-resource-ses-contactlist.html), and [DynamoDB transaction IAM](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/transaction-apis-iam.html). The IAM template grants underlying `GetItem`, `PutItem`, and `UpdateItem` operations used by the transactions rather than inventing a transaction-specific permission.
