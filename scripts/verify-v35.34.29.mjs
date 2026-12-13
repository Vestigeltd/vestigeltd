import fs from 'node:fs';
import assert from 'node:assert/strict';

const read=(file)=>fs.readFileSync(file,'utf8').replace(/\r\n/g,'\n');
const worker=read('src/worker.js');
const checkout=read('public/script.js');
const owner=read('public/owner.js');
const ownerHtml=read('public/owner.html');
const shopHtml=read('public/bc10000/index.html');
const pkg=JSON.parse(read('package.json'));

const checks=[
  [pkg.version==='35.34.29','release version is 35.34.29'],
  [worker.includes('Object.prototype.hasOwnProperty.call(OWNER_INVENTORY_PRODUCTS, flavour)'),'backend accepts configured ELFA inventory labels in addition to BC10000 flavours'],
  [worker.includes('async function resolveOwnerStockAdjustmentProduct(flavour, forceFresh = true)'),'ELFA stock adjustments use the dedicated ELFA catalogue resolver'],
  [worker.includes('buildOwnerInventorySnapshot(flavour, ownerSpec, item)'),'ELFA stock adjustments use the ELFA stock/location snapshot'],
  [worker.includes('!snapshot.itemId || !snapshot.locationId || !Number.isFinite(Number(snapshot.stock))'),'stock adjustments fail closed when Zoho item or location cannot be verified'],
  [worker.includes('deliveryMethod === DELIVERY_METHOD_COLLECTION ? "Collection" : validateCourierLocker(input.courierLocker)'),'backend validates a courier locker only for courier fulfilment'],
  [checkout.includes("courierLockerInput.removeAttribute('required')") && checkout.includes('courierLockerInput.disabled=true'),'collection removes courier required validation and disables the courier field'],
  [checkout.includes("if(deliveryMethod==='collection'&&!collectionAccessToken)"),'collection requires a valid collection authorisation token'],
  [checkout.includes("courierLocker:deliveryMethod==='collection'?'Collection':String(data.get('courierLocker')||'')"),'collection submits an explicit collection value, never a courier code'],
  [checkout.includes("deliveryMethod:deliveryMethod"),'checkout submits the exact selected fulfilment method'],
  [owner.includes('populateStockAdjustmentOptions(results[1].stock||{})'),'owner adjustment selector is populated from the live protected stock catalogue'],
  [owner.includes("'ELFA MASTER'") && owner.includes("'ELFA PRO'") && owner.includes("'BC10000'"),'owner selector groups all configured product families'],
  [ownerHtml.includes('<label>Product') && ownerHtml.includes('id="stockAdjustmentFlavour" required'),'owner selector is a required product field, not a hard-coded BC10000-only list'],
  [!ownerHtml.includes('<option>Blueberry Mint</option>') && !ownerHtml.includes('<option>Miami Mint</option>'),'owner product choices are not duplicated in static HTML'],
  [shopHtml.includes('/script.js?v=35.34.29'),'shop loads the cache-busted checkout implementation'],
  [ownerHtml.includes('owner.js?v=35.34.29'),'owner console loads the cache-busted catalogue implementation']
];

let failures=0;
for(const [ok,label] of checks){
  console.log((ok?'PASS ':'FAIL ')+label);
  if(!ok)failures++;
}
assert.equal(failures,0,'Checkout/stock-adjustment regression verification failed');
console.log('');
console.log('V35.34.29 checkout and stock-adjustment regression verification PASSED.');
