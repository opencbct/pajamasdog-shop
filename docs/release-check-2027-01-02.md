# 2027-01-02: Product-detail copy evidence check

## Scope
Remove the unsupported worldwide retailer-count claim from the product detail template, a destination for advertising and the shopping feed. The catalog's internal ranking field is not independently verified evidence of retailer distribution. Do not substitute another popularity, bestseller, stock or quality claim. Preserve prices, checkout, existing ranking, shipping/returns copy, and all supplier rules. No catalog/partner approval is implied.

## Reviewed
- Shop main `2e450a3cbc76a97658977c1a27a3da6e9fe294e6`; open draft PRs #1 and #2. The same retailer-count template is present in main and the candidate.
- App main `ae70cacd536b96617670e7039b39103bb6e858bb`; open draft PR #1 at `4acdbc7b93bfa2e355bb408932b48ebdd7b1b611`. Native PR CI reports success.
- Shop PR #2 head `9e261090b742a1fdc80fd76847a788543d25f886`: storefront/service CI reports success. Read its `docs/release-2027-01-01.md`. That file is absent from both main branches. No push workflow runs returned for either main, and no PR workflow run returned for shop PR #1's inspected head.
- Public search returned third-party results; direct public page retrieval was unavailable on this run. Prior browser observation of the claim is consistent with the source; current live website behavior and store listing status are not established by this run.

## Verification
Executed the original and changed inline product script with stubbed DOM, catalog and network. Reproduced the claim for a synthetic rank of 734 before the edit. After the edit, six rank cases (including absent, threshold, and large values) no longer show that text; purchase, bag and price copy remain. JavaScript syntax check passed. Added six Node regression tests to the existing CI test glob. No live requests from these tests, no actual checkout, no supplier order or mail.

## Remaining release gates
This is a stacked review branch based on PR #2's pinned head, not a deployment or a change to either main branch. Review and incorporate the narrow fix before sending traffic to affected product pages; existing production source still has the claim. The private preview and access policy were not modified. The live destination, product approvals, stock, fulfillment, store signing and existing PR release gates still require verification.

Authorized live Stripe and AWS order access is not available in this execution environment; connector discovery found no installed provider connection for these services. No actual payment records were inspected. This is unknown revenue, not zero revenue. Keep payment verification separate from visit and checkout telemetry; no revenue notification is warranted without payment evidence.
