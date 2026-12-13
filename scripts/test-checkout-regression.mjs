import fs from 'node:fs';
import assert from 'node:assert/strict';

const worker = fs.readFileSync(new URL('../src/worker.js', import.meta.url), 'utf8');
const client = fs.readFileSync(new URL('../public/script.js', import.meta.url), 'utf8');

function section(source, start, end, label) {
  const from = source.indexOf(start);
  assert.notEqual(from, -1, `Missing ${label} start marker`);
  const to = source.indexOf(end, from + start.length);
  assert.notEqual(to, -1, `Missing ${label} end marker`);
  return source.slice(from, to);
}

// Browser fulfilment validation: collection must never inherit courier locker requirements.
const fulfilmentUi = section(client, 'function syncFulfilmentUi(){', 'if(paymentPanel)', 'fulfilment UI');
assert.match(fulfilmentUi, /courierLockerInput\.required=false/);
assert.match(fulfilmentUi, /courierLockerInput\.removeAttribute\('required'\)/);
assert.match(fulfilmentUi, /courierLockerInput\.disabled=true/);
assert.match(fulfilmentUi, /courierLockerInput\.value=''/);
assert.match(fulfilmentUi, /courierLockerInput\.required=true/);

// Checkout submission must re-read the selected method and validate collection authorisation.
const submit = section(client, "if(form)form.addEventListener('submit',async function(event){", 'document.addEventListener(\'click\'', 'checkout submit handler');
assert.match(submit, /var deliveryMethod=selectedDeliveryMethod\(\)/);
assert.match(submit, /deliveryMethod==='collection'&&!collectionAccessToken/);
assert.match(submit, /if\(!form\.reportValidity\(\)\)return/);
assert.match(submit, /collectionAccessToken:deliveryMethod==='collection'\?collectionAccessToken:''/);
assert.match(submit, /courierLocker:deliveryMethod==='collection'\?'Collection':String\(data\.get\('courierLocker'\)\|\|''\)/);

// Server remains authoritative: collection bypasses courier locker validation but requires a
// checkout-bound access token; courier fulfilment still validates the locker code.
const validator = section(worker, 'function validateBankCartOrder(input', '__name(validateBankCartOrder');
assert.match(validator, /deliveryChargeFor\(deliveryMethod\)/);
assert.match(validator, /deliveryMethod === DELIVERY_METHOD_COLLECTION \? "Collection" : validateCourierLocker\(input\.courierLocker\)/);
assert.match(validator, /deliveryMethod === DELIVERY_METHOD_COLLECTION && !trustedStored/);
assert.match(validator, /requireCollectionAccessToken\(input\.collectionAccessToken, checkoutId\)/);
assert.match(validator, /submittedAmount - amount/);
assert.match(validator, /return \{ customerName, email, mobile,[\s\S]*deliveryMethod, deliveryCharge, courierLocker/);

// Server order preparation must be idempotent, reserve stock under item locks, and unwind
// every reservation if preparation fails.
const prepare = section(worker, 'async function prepareBankOrder(order, requestId)', '__name(prepareBankOrder');
assert.match(prepare, /if \(checkoutAttempt\.replay\) return \{ \.\.\.checkoutAttempt\.replay, replayed: true/);
assert.match(prepare, /acquireStockLock\(line\.itemId, order\.checkoutId\)/);
assert.match(prepare, /applyWebsiteReservationOverlay\(finalStock\.snapshot, line\.itemId, order\.checkoutId\)/);
assert.match(prepare, /addWebsiteReservation\(/);
assert.match(prepare, /releaseWebsiteReservation\(itemId, order\.checkoutId\)/);
assert.match(prepare, /for \(const lock of locks\.reverse\(\)\) await releaseStockLock\(lock\)/);
assert.match(prepare, /paymentMode: "bank_transfer"/);
assert.match(prepare, /order remains pending until the actual bank payment is verified/i);

// A customer payment notice is not proof of payment and must not confirm an order.
const claim = section(worker, 'async function claimBankPayment(checkoutToken, requestId)', '__name(claimBankPayment');
assert.match(claim, /paymentClaimSource: "customer_button"/);
assert.match(claim, /paymentReviewHoldStatus: "awaiting_owner_verification"/);
assert.match(claim, /This is not proof of payment/);
assert.match(claim, /Your order is not confirmed until verification is complete/);
assert.doesNotMatch(claim, /state:\s*"confirmed"/);

// Owner confirmation requires explicit confirmation of an actual bank credit and exact amount.
const manualConfirmation = section(worker, 'async function confirmBankPaymentManually(input)', '__name(confirmBankPaymentManually');
assert.match(manualConfirmation, /input\.bankCreditConfirmed !== true/);
assert.match(manualConfirmation, /actualAmount - Number\(order\.amount\)/);
assert.match(manualConfirmation, /paymentMode.*bank_transfer/);
assert.match(manualConfirmation, /state.*confirmed/);

// Status polling must distinguish confirmed, expired, cancelled and pending states.
const status = section(worker, 'async function getBankCheckoutStatus(token)', '__name(getBankCheckoutStatus');
assert.match(status, /state === "confirmed" \? "confirmed"/);
assert.match(status, /state === "expired" \? "expired"/);
assert.match(status, /state === "cancelled_customer" \|\| state === "cancelled_unpaid"/);
assert.match(status, /: "pending"/);

// Legacy PayPal verification is a separate path; it must not be mistaken for bank-transfer
// confirmation in the customer bank checkout.
const verify = section(worker, 'async function verifyPaymentAndOrder(token)', '__name(verifyPaymentAndOrder');
assert.match(verify, /isPaypalConfigured\(invoice\)/);
assert.match(verify, /verifiedSuccessfulPayments\(checkout\.invoiceId, checkout\.amount\)/);

console.log('PASS collection and courier browser validation');
console.log('PASS collection authorisation and server-side fulfilment validation');
console.log('PASS authoritative server pricing and total validation');
console.log('PASS checkout idempotency and stock reservation rollback guards');
console.log('PASS customer payment notice remains unconfirmed pending owner verification');
console.log('PASS manual bank confirmation requires explicit exact cleared credit');
console.log('PASS payment status state mapping');
console.log('PASS legacy PayPal verification kept separate from bank-transfer flow');
console.log('NOTE These are source-level regression guards, not live Zoho or bank integration tests.');
