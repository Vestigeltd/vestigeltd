
(function(){
'use strict';

var API_URL='/api/zoho';
var keyInput=document.getElementById('adminKey');
var rememberTab=document.getElementById('rememberTab');
var unlockButton=document.getElementById('unlockConsole');
var lockButton=document.getElementById('lockConsole');
var loginPanel=document.getElementById('loginPanel');
var consolePanel=document.getElementById('consolePanel');
var loginMessage=document.getElementById('loginMessage');
var securityStatus=document.getElementById('securityStatus');
var operationMessage=document.getElementById('operationMessage');
var refInput=document.getElementById('paymentReference');
var orderPanel=document.getElementById('orderPanel');
var currentOrder=null;
var adminKey='';
var recentOrdersCache=[];
var activeOrderFilter='all';
var autoRefreshTimer=null;
var auditEventsCache=[];
var activeAuditFilter='all';
var exceptionCache=[];
var productPriceSyncPreviewState=null;

function esc(value){
  return String(value==null?'':value).replace(/[&<>"']/g,function(c){
    return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];
  });
}
function money(value){return 'R'+Number(value||0).toFixed(2);}
function fmtDateTime(value){
  var n=Number(value||0);
  if(!n)return '—';
  var d=new Date(n);
  return isNaN(d.getTime())?'—':d.toLocaleString();
}
function stateLabel(value){
  return String(value||'unknown').replace(/_/g,' ');
}

function orderGroup(state){
  state=String(state||'');
  if(state==='confirmed')return 'confirmed';
  if(state==='pending_payment'||state==='confirming_payment'||state==='cancelling_customer'||state==='cancelling_unpaid_admin')return 'pending';
  if(state==='cancelled_unpaid'||state==='cancelled_customer'||state==='expired')return 'closed';
  return 'other';
}
function expiryText(order){
  var state=String(order&&order.state||'');
  if(state!=='pending_payment')return {text:'—',cls:'closed'};
  var end=Number(order.paymentExpiresAt||0);
  if(!end)return {text:'Unknown',cls:'closed'};
  var ms=end-Date.now();
  if(ms<=0)return {text:'Expired',cls:'soon'};
  var mins=Math.ceil(ms/60000);
  return {text:mins+' min',cls:mins<=5?'soon':''};
}
function updateDashboardCounts(orders){
  var pending=0,confirmed=0,closed=0,paymentAction=0;
  orders.forEach(function(o){
    var g=orderGroup(o.state);
    if(g==='pending')pending++;
    else if(g==='confirmed')confirmed++;
    else if(g==='closed')closed++;
    if(o.state==='pending_payment'&&Number(o.paymentClaimedAt||0)>0)paymentAction++;
  });
  document.getElementById('paymentActionCount').textContent=String(paymentAction);
  document.getElementById('pendingCount').textContent=String(pending);
  document.getElementById('confirmedCount').textContent=String(confirmed);
  document.getElementById('closedCount').textContent=String(closed);
  document.getElementById('recentCount').textContent=String(orders.length);
}
function updateLastRefresh(){
  var el=document.getElementById('lastRefresh');
  if(el)el.textContent='Last refreshed '+new Date().toLocaleTimeString();
}
async function copyText(value,button){
  try{
    await navigator.clipboard.writeText(String(value||''));
    var old=button.textContent;
    button.textContent='Copied';
    setTimeout(function(){button.textContent=old;},1000);
  }catch(_){
    window.prompt('Copy value:',String(value||''));
  }
}
function scheduleAutoRefresh(){
  if(autoRefreshTimer){clearInterval(autoRefreshTimer);autoRefreshTimer=null;}
  var box=document.getElementById('autoRefresh');
  if(box&&box.checked){
    autoRefreshTimer=setInterval(function(){
      if(!consolePanel.hidden&&adminKey)refreshDashboard(true);
    },60000);
  }
}

function setMessage(el,text,type){
  if(!el)return;
  el.textContent=text||'';
  el.className='owner-message'+(type?' '+type:'');
}
function getStoredKey(){return '';}
function saveKey(_key){
  // Owner credentials remain memory-only. They are never persisted in browser storage.
}
function clearKey(){adminKey='';}
async function api(payload){
  if(!adminKey)throw new Error('Owner console is locked.');
  var response=await fetch(API_URL,{
    method:'POST',
    headers:{
      'Content-Type':'application/json',
      'X-Vestige-Payment-Admin-Key':adminKey
    },
    credentials:'same-origin',
    cache:'no-store',
    body:JSON.stringify(payload)
  });
  var ct=(response.headers.get('content-type')||'').toLowerCase();
  var data=ct.indexOf('application/json')!==-1?await response.json():null;
  if(!response.ok){
    var error=new Error((data&&data.message)||('Request failed ('+response.status+').'));
    error.status=response.status;
    throw error;
  }
  return data||{};
}
function lockConsole(){
  if(autoRefreshTimer){clearInterval(autoRefreshTimer);autoRefreshTimer=null;}
  clearKey();
  currentOrder=null;
  if(keyInput)keyInput.value='';
  consolePanel.hidden=true;
  loginPanel.hidden=false;
  lockButton.hidden=true;
  securityStatus.textContent='Locked';
  securityStatus.classList.remove('unlocked');
  orderPanel.hidden=true;
  setMessage(operationMessage,'');
}
async function unlock(){
  var candidate=String(keyInput&&keyInput.value||'').trim();
  if(!candidate){
    setMessage(loginMessage,'Enter the payment-admin key.','error');
    return;
  }
  unlockButton.disabled=true;
  setMessage(loginMessage,'Verifying secure owner access…');
  adminKey=candidate;
  try{
    var health=await api({action:'admin_bank_confirmation_health'});
    if(!health.ready)throw new Error('Owner API is not ready.');
    saveKey(candidate);
    loginPanel.hidden=true;
    consolePanel.hidden=false;
    lockButton.hidden=false;
    securityStatus.textContent='Unlocked';
    securityStatus.classList.add('unlocked');
    document.getElementById('healthState').textContent='Ready';
    document.getElementById('healthDetail').textContent=(health.ownerNotificationsConfigured?'Email alerts ready · ':'Email alerts need setup · ')+(health.zohoBankAccountMapped?'Zoho bank mapping configured':'Admin API connected');
    setMessage(loginMessage,'');
    await refreshDashboard();
    scheduleAutoRefresh();
  }catch(e){
    clearKey();
    setMessage(loginMessage,e.status===401?'Incorrect owner key.':e.message,'error');
  }finally{
    unlockButton.disabled=false;
  }
}
async function refreshDashboard(silent){
  if(!silent)setMessage(operationMessage,'Refreshing owner dashboard…');
  try{
    var results=await Promise.all([
      api({action:'admin_recent_orders',limit:25}),
      api({action:'admin_stock_dashboard'}),
      api({action:'admin_recent_audit_events',limit:75}),
      api({action:'admin_order_exceptions',limit:50})
    ]);
    recentOrdersCache=results[0].orders||[];
    auditEventsCache=results[2].events||[];
    exceptionCache=results[3].exceptions||[];
    updateDashboardCounts(recentOrdersCache);
    renderRecent(recentOrdersCache);
    renderStock(results[1].stock||{});
    populateStockAdjustmentOptions(results[1].stock||{});
    renderAudit(auditEventsCache);
    renderExceptions(exceptionCache);
    var stockRows=Object.values(results[1].stock||{});
    var urgentStock=stockRows.some(function(item){return item.alertLevel==='critical'||item.alertLevel==='out';});
    var lowStock=stockRows.some(function(item){return item.alertLevel==='low';});
    document.getElementById('stockState').textContent=urgentStock?'Attention':(lowStock?'Low':'Live');
    updateLastRefresh();
    if(!silent)setMessage(operationMessage,'Dashboard refreshed.','ok');
  }catch(e){
    if(e.status===401){lockConsole();setMessage(loginMessage,'Owner session expired. Unlock again.','error');return;}
    document.getElementById('stockState').textContent='Check';
    if(!silent)setMessage(operationMessage,e.message,'error');
  }
}


function renderProductPricing(rows,status){
  var host=document.getElementById('productPricingTable');
  if(!host)return;
  rows=Array.isArray(rows)?rows:[];
  status=status||{};
  var verified=rows.filter(function(row){return row.zohoPrice!==null&&row.zohoPrice!==undefined&&row.zohoPrice!==''&&Number.isFinite(Number(row.zohoPrice));}).length;
  document.getElementById('productPricingMatchState').textContent=status.allPricesMatch?'All aligned':'Review required';
  document.getElementById('productPricingSource').textContent=status.source||'Worker defaults';
  document.getElementById('productPricingVariantCount').textContent=verified+' / 8';
  document.getElementById('productPricingLastSync').textContent=status.updatedAt?new Date(status.updatedAt).toLocaleString():'Not synced';
  if(!rows.length){
    host.innerHTML='<div class="owner-audit-help">No ELFA pricing rows were returned.</div>';
    return;
  }
  host.innerHTML='<table class="owner-table"><thead><tr><th>Product</th><th>SKU</th><th>Website</th><th>Zoho Books</th><th>Price check</th><th>Stock</th></tr></thead><tbody>'+
    rows.map(function(row){
      var site=Number.isFinite(Number(row.websitePrice))?money(row.websitePrice):'—';
      var hasZohoPrice=row.zohoPrice!==null&&row.zohoPrice!==undefined&&row.zohoPrice!=='';
      var zoho=hasZohoPrice&&Number.isFinite(Number(row.zohoPrice))?money(row.zohoPrice):'Not verified';
      var check=!row.active?'Item not verified':(row.priceMatches?'Match':'Mismatch');
      var stock=Number.isFinite(Number(row.stock))?String(Math.max(0,Math.floor(Number(row.stock)))):'—';
      return '<tr><td><strong>'+esc(row.productFamily)+' · '+esc(row.variant)+'</strong></td><td>'+esc(row.sku||'—')+'</td><td>'+esc(site)+'</td><td>'+esc(zoho)+'</td><td>'+esc(check)+'</td><td>'+esc(stock)+'</td></tr>';
    }).join('')+'</tbody></table>';
}
async function refreshProductPricing(silent){
  if(!adminKey)return;
  if(!silent)setMessage(document.getElementById('productPricingMessage'),'Checking live Zoho Books prices…');
  var button=document.getElementById('refreshProductPricing');
  if(button)button.disabled=true;
  try{
    var result=await api({action:'admin_product_price_status'});
    renderProductPricing(result.rows||[],result);
    if(!silent)setMessage(document.getElementById('productPricingMessage'),result.allPricesMatch?'All eight ELFA prices match Zoho Books.':'Review the mismatches or missing Zoho item mappings before syncing.',''+(result.allPricesMatch?'ok':''));
  }catch(e){
    if(e.status===401){lockConsole();setMessage(loginMessage,'Owner session expired. Unlock again.','error');return;}
    if(!silent)setMessage(document.getElementById('productPricingMessage'),e.message,'error');
  }finally{
    if(button)button.disabled=false;
  }
}
function renderProductPriceSyncPreview(preview){
  productPriceSyncPreviewState=preview||null;
  var panel=document.getElementById('productPriceSyncPreview');
  if(!panel)return;
  panel.hidden=false;
  var familyPrices=preview.familyPrices||{};
  document.getElementById('previewMasterPrice').textContent=Number.isFinite(Number(familyPrices['ELFA MASTER']))?money(familyPrices['ELFA MASTER']):'—';
  document.getElementById('previewPodsPrice').textContent=Number.isFinite(Number(familyPrices['ELFA PRO']))?money(familyPrices['ELFA PRO']):'—';
  var rows=Array.isArray(preview.rows)?preview.rows:[];
  document.getElementById('previewVariantCount').textContent=rows.length+' / 8';
  document.getElementById('productPriceSyncDetail').textContent=rows.map(function(row){
    var hasZohoPrice=row.zohoPrice!==null&&row.zohoPrice!==undefined&&row.zohoPrice!=='';
    return row.variant+': website '+(Number.isFinite(Number(row.websitePrice))?money(row.websitePrice):'—')+' → Zoho '+(hasZohoPrice&&Number.isFinite(Number(row.zohoPrice))?money(row.zohoPrice):'—');
  }).join(' · ');
  var blockers=Array.isArray(preview.blockers)?preview.blockers:[];
  var blockerHost=document.getElementById('productPriceSyncBlockers');
  blockerHost.textContent=blockers.join(' ');
  blockerHost.hidden=!blockers.length;
  document.getElementById('productPriceSyncConfirmationRequired').textContent=preview.confirmationRequired||'SYNC ELFA PRICES';
  document.getElementById('productPriceSyncConfirmation').value='';
  document.getElementById('applyProductPriceSync').disabled=!preview.canApply;
}
async function previewProductPriceSync(){
  var button=document.getElementById('previewProductPriceSync');
  button.disabled=true;
  setMessage(document.getElementById('productPricingMessage'),'Building a read-only price-sync preview…');
  try{
    var result=await api({action:'admin_preview_product_price_sync'});
    var preview=result.preview||{};
    renderProductPricing(preview.rows||[],preview);
    renderProductPriceSyncPreview(preview);
    setMessage(document.getElementById('productPricingMessage'),preview.canApply?'Preview ready. Confirm the phrase to sync website pricing from Zoho Books.':'Preview complete. Resolve every blocker before applying a sync.',preview.canApply?'ok':'');
  }catch(e){setMessage(document.getElementById('productPricingMessage'),e.message,'error');}
  finally{button.disabled=false;}
}
async function applyProductPriceSync(){
  if(!productPriceSyncPreviewState||!productPriceSyncPreviewState.canApply)return;
  var confirmation=String(document.getElementById('productPriceSyncConfirmation').value||'').trim().toUpperCase();
  if(confirmation!==String(productPriceSyncPreviewState.confirmationRequired||'').toUpperCase()){
    setMessage(document.getElementById('productPricingMessage'),'Type the exact confirmation phrase shown in the preview.','error');
    return;
  }
  var button=document.getElementById('applyProductPriceSync');
  button.disabled=true;
  setMessage(document.getElementById('productPricingMessage'),'Synchronising website prices from Zoho Books…');
  try{
    var result=await api({
      action:'admin_apply_product_price_sync',
      confirmation:confirmation,
      previewFingerprint:productPriceSyncPreviewState.previewFingerprint
    });
    productPriceSyncPreviewState=null;
    document.getElementById('productPriceSyncPreview').hidden=true;
    renderProductPricing(result.rows||[],{allPricesMatch:true,source:'Zoho Books',updatedAt:result.updatedAt||null});
    setMessage(document.getElementById('productPricingMessage'),result.message||'Website prices synchronised.','ok');
    await refreshDashboard(true);
  }catch(e){setMessage(document.getElementById('productPricingMessage'),e.message,'error');button.disabled=false;}
}
function renderExceptions(items){
  var host=document.getElementById('exceptionList');
  if(!host)return;
  exceptionCache=items||[];
  var critical=exceptionCache.filter(function(x){return x.severity==='critical';}).length;
  var warning=exceptionCache.filter(function(x){return x.severity==='warning';}).length;
  document.getElementById('criticalExceptionCount').textContent=String(critical);
  document.getElementById('warningExceptionCount').textContent=String(warning);
  document.getElementById('totalExceptionCount').textContent=String(exceptionCache.length);

  if(!exceptionCache.length){
    host.innerHTML='<div class="owner-exception-empty">No actionable exceptions were detected in the recent order set.</div>';
    return;
  }

  host.innerHTML=exceptionCache.map(function(item){
    return '<article class="owner-exception '+esc(item.severity||'warning')+'">'+
      '<div class="owner-exception-main">'+
        '<h3>'+esc(item.title||'Order requires attention')+'</h3>'+
        '<p>'+esc(item.message||'Review this order before taking further action.')+'</p>'+
        '<div class="owner-exception-meta">'+
          '<span class="owner-exception-ref">'+esc(item.paymentReference||'—')+'</span>'+
          '<span>'+esc(stateLabel(item.state))+'</span>'+
          '<span>'+money(item.amount)+'</span>'+
          '<span>'+Number(item.totalQuantity||0)+' item(s)</span>'+
          '<span>Updated '+esc(fmtDateTime(item.updatedAt))+'</span>'+
        '</div>'+
      '</div>'+
      '<div>'+
        '<span class="owner-exception-severity '+esc(item.severity||'warning')+'">'+esc(item.severity||'warning')+'</span> '+
        '<button class="owner-filter" type="button" data-open-ref="'+esc(item.paymentReference||'')+'">Open order</button>'+
      '</div>'+
    '</article>';
  }).join('');
}
async function refreshExceptions(silent){
  try{
    var result=await api({action:'admin_order_exceptions',limit:50});
    renderExceptions(result.exceptions||[]);
    if(!silent)setMessage(operationMessage,'Exception scan completed.','ok');
  }catch(e){
    if(e.status===401){lockConsole();setMessage(loginMessage,'Owner session expired. Unlock again.','error');return;}
    if(!silent)setMessage(operationMessage,e.message,'error');
  }
}

function auditActionLabel(action){
  var labels={
    bank_order_created:'Order created',
    customer_cancel_order:'Customer cancelled',
    admin_cancel_unpaid_order:'Owner voided unpaid',
    admin_confirm_bank_payment:'Payment confirmation',
    admin_update_fulfilment:'Fulfilment update',
    customer_fulfilment_email:'Customer status email'
  };
  return labels[action]||String(action||'Activity').replace(/_/g,' ');
}
function renderAudit(events){
  var host=document.getElementById('auditLog');
  if(!host)return;
  var filtered=(events||[]).filter(function(e){
    if(activeAuditFilter==='all')return true;
    if(activeAuditFilter==='failed')return String(e.outcome||'')==='failed';
    return String(e.actor||'')===activeAuditFilter;
  });
  if(!filtered.length){
    host.innerHTML='<p class="owner-message">No audit events match this filter.</p>';
    return;
  }
  host.innerHTML='<table class="owner-table"><thead><tr><th>Time</th><th>Actor</th><th>Action</th><th>Ref</th><th>Outcome</th><th>Details</th></tr></thead><tbody>'+
    filtered.map(function(e){
      var ref=e.paymentReference||'—';
      var detail=e.message||'—';
      return '<tr><td>'+esc(fmtDateTime(e.at))+'</td><td>'+esc(e.actor||'system')+'</td><td>'+esc(auditActionLabel(e.action))+'</td><td><strong>'+esc(ref)+'</strong></td><td><span class="owner-audit-outcome '+esc(e.outcome||'')+'">'+esc(e.outcome||'recorded')+'</span></td><td class="owner-audit-message">'+esc(detail)+'</td></tr>';
    }).join('')+'</tbody></table>';
}
async function refreshAudit(silent){
  try{
    var result=await api({action:'admin_recent_audit_events',limit:75});
    auditEventsCache=result.events||[];
    renderAudit(auditEventsCache);
    if(!silent)setMessage(operationMessage,'Activity log refreshed.','ok');
  }catch(e){
    if(e.status===401){lockConsole();setMessage(loginMessage,'Owner session expired. Unlock again.','error');return;}
    if(!silent)setMessage(operationMessage,e.message,'error');
  }
}

function renderRecent(orders){
  var host=document.getElementById('recentOrders');
  var filtered=(orders||[]).filter(function(o){
    return activeOrderFilter==='all'||orderGroup(o.state)===activeOrderFilter;
  });
  if(!filtered.length){
    host.innerHTML='<p class="owner-message">No orders match this filter.</p>';
    return;
  }
  host.innerHTML='<table class="owner-table"><thead><tr><th>Ref</th><th>State</th><th>Fulfilment</th><th>Total</th><th>Qty</th><th>Expires</th><th>Updated</th><th></th></tr></thead><tbody>'+
    filtered.map(function(o){
      var ex=expiryText(o);
      var rowClass=orderGroup(o.state)==='pending'?'owner-row-pending':(orderGroup(o.state)==='confirmed'?'owner-row-confirmed':'');
      return '<tr class="'+rowClass+(Number(o.paymentClaimedAt||0)>0&&o.state==='pending_payment'?' owner-row-payment-claimed':'')+'"><td><strong>'+esc(o.paymentReference)+'</strong> <button class="owner-copy" type="button" data-copy-ref="'+esc(o.paymentReference)+'" aria-label="Copy '+esc(o.paymentReference)+'">Copy</button></td><td>'+esc(stateLabel(o.state))+(Number(o.paymentClaimedAt||0)>0&&o.state==='pending_payment'?'<br><span class="owner-payment-claimed-badge">CUSTOMER SAYS PAID</span>':'')+'</td><td>'+esc(o.state==='confirmed'?stateLabel((o.fulfilment&&o.fulfilment.state)||'confirmed'):'—')+'</td><td>'+money(o.amount)+'</td><td>'+Number(o.totalQuantity||0)+'</td><td><span class="owner-expiry '+esc(ex.cls)+'">'+esc(ex.text)+'</span></td><td>'+esc(fmtDateTime(o.updatedAt))+'</td><td><button type="button" data-open-ref="'+esc(o.paymentReference)+'">Open</button></td></tr>';
    }).join('')+'</tbody></table>';
}
function renderStock(stock){
  var host=document.getElementById('stockTable');
  var alerts=document.getElementById('stockAlerts');
  var rows=Object.keys(stock).map(function(name){return [name,stock[name]||{}];});

  if(!rows.length){
    host.innerHTML='<p class="owner-message">No stock data returned.</p>';
    if(alerts)alerts.innerHTML='';
    return;
  }

  var attention=rows.filter(function(row){
    return ['low','critical','out'].indexOf(String(row[1].alertLevel||''))!==-1;
  });

  if(alerts){
    if(!attention.length){
      alerts.innerHTML='<div class="owner-exception-empty">All flavours are above the low-stock attention threshold.</div>';
    }else{
      alerts.innerHTML=attention.map(function(row){
        var name=row[0],item=row[1];
        var level=String(item.alertLevel||'low');
        var message=level==='out'
          ? 'No immediately sellable units remain.'
          : (level==='critical'
              ? 'Only '+Number(item.sellableStock||0)+' sellable unit(s) remain.'
              : 'Stock is running low at '+Number(item.sellableStock||0)+' sellable unit(s).');
        return '<div class="owner-stock-alert '+esc(level)+'"><strong>'+esc(name)+':</strong> '+esc(message)+
          (Number(item.websiteReserved||0)>0?' '+Number(item.websiteReserved||0)+' unit(s) are currently held by pending website order(s).':'')+
          '</div>';
      }).join('');
    }
  }

  host.innerHTML='<table class="owner-table"><thead><tr><th>Flavour</th><th>Zoho stock</th><th>Reserved</th><th>Owner excluded</th><th>Sellable now</th><th>Status</th></tr></thead><tbody>'+
    rows.map(function(row){
      var name=row[0],item=row[1]||{};
      var level=String(item.alertLevel||'healthy');
      var status=level==='healthy'?'Healthy':(level==='low'?'Low stock':(level==='critical'?'Critical':'Out of stock'));
      return '<tr class="owner-stock-row '+esc(level)+'">'+
        '<td>'+esc(name)+'</td>'+
        '<td class="owner-stock-value">'+Number(item.zohoStock||0)+'</td>'+
        '<td class="owner-stock-reserved">'+Number(item.websiteReserved||0)+'</td>'+
        '<td class="owner-stock-excluded">'+Number(item.ownerExcluded||0)+'</td>'+
        '<td class="owner-stock-value">'+Number(item.sellableStock||0)+'</td>'+
        '<td class="'+(level==='healthy'?'owner-ok':'owner-warn')+'">'+esc(status)+'</td>'+
      '</tr>';
    }).join('')+'</tbody></table>';
}
function fulfilmentUiState(order){
  var delivery=String(order&&order.deliveryMethod||'');
  var f=order&&order.fulfilment||{};
  var state=String(f.state||'confirmed');
  var labels={confirmed:'Payment confirmed',preparing:'Preparing order',ready_for_collection:'Ready for collection',dispatched:'Dispatched',completed:delivery==='collection'?'Collected / completed':'Delivered / completed'};
  var next=null,text='Fulfilment complete';
  if(String(order&&order.state||'')!=='confirmed'){text='Confirm payment first';}
  else if(state==='confirmed'){next='preparing';text='Start preparing order';}
  else if(state==='preparing'&&delivery==='collection'){next='ready_for_collection';text='Mark ready for collection';}
  else if(state==='preparing'){next='dispatched';text='Mark dispatched';}
  else if(state==='ready_for_collection'){next='completed';text='Mark collected / completed';}
  else if(state==='dispatched'){next='completed';text='Mark delivered / completed';}
  return {state:state,label:labels[state]||stateLabel(state),next:next,buttonText:text};
}
function renderFulfilment(order){
  var panel=document.getElementById('fulfilmentPanel');if(!panel)return;
  var ui=fulfilmentUiState(order);
  var f=order.fulfilment||{};
  var collection=order.deliveryMethod==='collection';
  document.getElementById('fulfilmentState').textContent=String(order.state)==='confirmed'?ui.label:'Payment not confirmed';
  document.getElementById('fulfilmentState').className='owner-state-pill '+(String(order.state)==='confirmed'?ui.state:'pending_payment');
  document.getElementById('fulfilmentMethod').textContent=collection?'Collection from Vestige Ltd':'The Courier Guy — Locker to Locker';
  document.getElementById('fulfilmentUpdatedAt').textContent=fmtDateTime(f.updatedAt);
  var field=document.getElementById('fulfilmentTrackingField');
  field.hidden=collection;
  var tracking=document.getElementById('fulfilmentTrackingReference');
  tracking.value=collection?'':String(f.trackingReference||'');
  tracking.disabled=collection||ui.state==='completed'||ui.state==='dispatched';
  var button=document.getElementById('fulfilmentNextAction');
  button.textContent=ui.buttonText;
  button.dataset.nextState=ui.next||'';
  button.disabled=!ui.next;
  setMessage(document.getElementById('fulfilmentMessage'),'');
}
async function updateFulfilment(){
  if(!currentOrder)return;
  var button=document.getElementById('fulfilmentNextAction');
  var next=String(button.dataset.nextState||'');
  if(!next)return;
  var tracking=String(document.getElementById('fulfilmentTrackingReference').value||'').trim();
  if(next==='dispatched'&&!tracking){
    setMessage(document.getElementById('fulfilmentMessage'),'Enter the courier tracking reference before marking this order dispatched.','error');
    return;
  }
  var ui=fulfilmentUiState(currentOrder);
  var ok=window.confirm('UPDATE FULFILMENT\n\n'+currentOrder.paymentReference+'\n'+ui.buttonText+'?\n\nThis update will be visible on the customer Order Status page and recorded in the audit log.');
  if(!ok)return;
  button.disabled=true;
  setMessage(document.getElementById('fulfilmentMessage'),'Updating fulfilment…');
  try{
    var result=await api({action:'admin_update_fulfilment',paymentReference:currentOrder.paymentReference,fulfilmentState:next,trackingReference:tracking});
    currentOrder=result.order||currentOrder;
    renderOrder(currentOrder);
    setMessage(document.getElementById('fulfilmentMessage'),result.message||'Fulfilment updated.','ok');
    await refreshDashboard(true);
    await refreshAudit(true);
  }catch(e){
    setMessage(document.getElementById('fulfilmentMessage'),e.message,'error');
    button.disabled=false;
  }
}

function renderOrder(order){
  currentOrder=order;
  orderPanel.hidden=false;
  document.getElementById('orderTitle').textContent=order.paymentReference||'Order';
  var state=document.getElementById('orderState');
  state.textContent=stateLabel(order.state);
  state.className='owner-state-pill '+String(order.state||'');
  document.getElementById('orderAmount').textContent=money(order.amount);
  document.getElementById('orderQuantity').textContent=String(order.totalQuantity||0);
  document.getElementById('orderCustomer').textContent=(order.customer&&order.customer.name)||'—';
  document.getElementById('orderLocker').textContent=order.deliveryMethod==='collection'?'Collection from Vestige Ltd':('Courier — '+(order.courierLocker||'locker not recorded'));
  document.getElementById('invoiceId').textContent=order.invoiceId||'Not created';
  document.getElementById('paymentId').textContent=order.paymentId||'Not created';
  document.getElementById('storedPaymentDate').textContent=order.paymentDate||'—';
  document.getElementById('confirmAmount').value=Number(order.amount||0).toFixed(2);

  var table=document.getElementById('orderItems');
  var reservations=order.reservations||[];
  table.innerHTML='<table class="owner-table"><thead><tr><th>Flavour</th><th>Qty</th><th>Reservation</th><th>Expires</th></tr></thead><tbody>'+
    (order.items||[]).map(function(item){
      var r=reservations.find(function(x){return String(x.itemId)===String(item.itemId);})||{};
      return '<tr><td>'+esc(item.flavour)+'</td><td>'+Number(item.quantity||0)+'</td><td class="'+(r.reservationActive?'owner-ok':'owner-warn')+'">'+(r.reservationActive?'Active':'Not active')+'</td><td>'+esc(fmtDateTime(r.reservationExpiresAt))+'</td></tr>';
    }).join('')+'</tbody></table>';

  document.getElementById('confirmPayment').disabled=!order.confirmable;
  document.getElementById('cancelUnpaid').disabled=!order.cancellable;
  renderFulfilment(order);
}
async function lookup(refOverride){
  var ref=String(refOverride||refInput.value||'').trim().toUpperCase();
  if(!/^V\d{4,8}$/.test(ref)){
    setMessage(operationMessage,'Enter a valid V000x payment reference.','error');
    return;
  }
  refInput.value=ref;
  setMessage(operationMessage,'Loading '+ref+'…');
  try{
    var result=await api({action:'admin_order_lookup',paymentReference:ref});
    renderOrder(result.order);
    setMessage(operationMessage,ref+' loaded.','ok');
    orderPanel.scrollIntoView({behavior:'smooth',block:'start'});
  }catch(e){
    setMessage(operationMessage,e.message,'error');
  }
}
function todayLocal(){
  var d=new Date();
  var y=d.getFullYear(),m=String(d.getMonth()+1).padStart(2,'0'),day=String(d.getDate()).padStart(2,'0');
  return y+'-'+m+'-'+day;
}
async function confirmPayment(){
  if(!currentOrder)return;
  var att=document.getElementById('bankCreditAttestation');
  var amount=Number(document.getElementById('confirmAmount').value||0);
  var paymentDate=String(document.getElementById('paymentDate').value||'');
  if(!att.checked){
    setMessage(operationMessage,'You must personally verify the cleared bank credit before confirmation.','error');
    return;
  }
  if(Math.abs(amount-Number(currentOrder.amount||0))>0.005){
    setMessage(operationMessage,'The amount entered must exactly match '+money(currentOrder.amount)+'.','error');
    return;
  }
  if(!paymentDate){
    setMessage(operationMessage,'Select the bank payment date.','error');
    return;
  }
  var ref=currentOrder.paymentReference;
  var ok=window.confirm(
    'FINAL PAYMENT CONFIRMATION\\n\\n'+ref+'\\nExact amount: '+money(amount)+'\\nPayment date: '+paymentDate+
    '\\n\\nContinue only if this credit is visibly cleared in the bank account. This action creates/recovers the Zoho invoice and customer payment.'
  );
  if(!ok)return;

  var btn=document.getElementById('confirmPayment');
  btn.disabled=true;
  setMessage(operationMessage,'Confirming '+ref+' and synchronising Zoho…');
  try{
    var result=await api({
      action:'admin_confirm_bank_payment',
      paymentReference:ref,
      actualAmount:amount,
      paymentDate:paymentDate,
      bankCreditConfirmed:true
    });
    setMessage(operationMessage,(result.message||'Payment confirmed and Zoho synchronized.')+(result.invoiceEmailSent?' Customer paid invoice emailed by Zoho.':' WARNING: customer invoice email was not confirmed; review Activity Log.'),'ok');
    att.checked=false;
    await lookup(ref);
    await refreshDashboard();
  }catch(e){
    setMessage(operationMessage,e.message,'error');
    try{
      operationMessage.scrollIntoView({behavior:'smooth',block:'center'});
      operationMessage.setAttribute('tabindex','-1');
      operationMessage.focus({preventScroll:true});
    }catch(_){}
    btn.disabled=false;
  }
}
async function sendTestAlert(){
  var btn=document.getElementById('sendTestAlert');
  btn.disabled=true;
  setMessage(operationMessage,'Sending a live owner notification test…');
  try{
    var result=await api({action:'admin_notification_test'});
    setMessage(operationMessage,result.message||'Test owner notification sent.','ok');
  }catch(e){
    setMessage(operationMessage,e.message,'error');
  }finally{
    btn.disabled=false;
  }
}
async function cancelUnpaid(){
  if(!currentOrder)return;
  var ref=currentOrder.paymentReference;
  var ok=window.confirm(
    'VOID UNPAID ORDER '+ref+'?\\n\\nUse this only when no bank payment was received. The website reservation will be released immediately.'
  );
  if(!ok)return;
  var typed=window.prompt('Type '+ref+' to confirm the unpaid cancellation:','');
  if(String(typed||'').trim().toUpperCase()!==ref){
    setMessage(operationMessage,'Cancellation stopped. Reference confirmation did not match.','error');
    return;
  }
  var btn=document.getElementById('cancelUnpaid');
  btn.disabled=true;
  setMessage(operationMessage,'Voiding '+ref+' and releasing stock…');
  try{
    var result=await api({action:'admin_cancel_unpaid_bank_order',paymentReference:ref});
    setMessage(operationMessage,result.message||'Unpaid order cancelled.','ok');
    await lookup(ref);
    await refreshDashboard();
  }catch(e){
    setMessage(operationMessage,e.message,'error');
    btn.disabled=false;
  }
}

unlockButton.addEventListener('click',unlock);
keyInput.addEventListener('keydown',function(e){if(e.key==='Enter'){e.preventDefault();unlock();}});
lockButton.addEventListener('click',lockConsole);
document.getElementById('sendTestAlert').addEventListener('click',sendTestAlert);
document.getElementById('refreshDashboard').addEventListener('click',refreshDashboard);
document.getElementById('lookupOrder').addEventListener('click',function(){lookup();});
refInput.addEventListener('keydown',function(e){if(e.key==='Enter'){e.preventDefault();lookup();}});
document.getElementById('confirmPayment').addEventListener('click',confirmPayment);
document.getElementById('cancelUnpaid').addEventListener('click',cancelUnpaid);
document.getElementById('fulfilmentNextAction').addEventListener('click',updateFulfilment);
document.getElementById('recentOrders').addEventListener('click',function(e){
  var button=e.target.closest('[data-open-ref]');
  if(button)lookup(button.getAttribute('data-open-ref'));
});

document.getElementById('paymentDate').value=todayLocal();


document.querySelectorAll('[data-order-filter]').forEach(function(button){
  button.addEventListener('click',function(){
    activeOrderFilter=button.getAttribute('data-order-filter')||'all';
    document.querySelectorAll('[data-order-filter]').forEach(function(b){b.classList.remove('active');});
    button.classList.add('active');
    renderRecent(recentOrdersCache);
  });
});
document.getElementById('autoRefresh').addEventListener('change',scheduleAutoRefresh);
document.getElementById('recentOrders').addEventListener('click',function(e){
  var copy=e.target.closest('[data-copy-ref]');
  if(copy){
    copyText(copy.getAttribute('data-copy-ref'),copy);
    return;
  }
});


document.getElementById('refreshAudit').addEventListener('click',function(){refreshAudit(false);});
document.querySelectorAll('[data-audit-filter]').forEach(function(button){
  button.addEventListener('click',function(){
    activeAuditFilter=button.getAttribute('data-audit-filter')||'all';
    document.querySelectorAll('[data-audit-filter]').forEach(function(b){b.classList.remove('active');});
    button.classList.add('active');
    renderAudit(auditEventsCache);
  });
});

document.getElementById('refreshExceptions').addEventListener('click',function(){refreshExceptions(false);});


/* V35_12_1_OWNER_WEBSITE_HEALTH
   Read-only smoke tests moved into the authenticated Owner Console. */
function healthResult(name,ok,detail){
  return {name:name,ok:!!ok,detail:String(detail||'')};
}

function renderWebsiteHealth(results){
  var host=document.getElementById('websiteHealthResults');
  var state=document.getElementById('websiteHealthState');
  var passedEl=document.getElementById('websiteHealthPassed');
  var failedEl=document.getElementById('websiteHealthFailed');
  var timeEl=document.getElementById('websiteHealthTime');
  if(!host||!state)return;

  var passed=results.filter(function(x){return x.ok;}).length;
  var failed=results.length-passed;

  passedEl.textContent=String(passed);
  failedEl.textContent=String(failed);
  timeEl.textContent=new Date().toLocaleTimeString();
  state.textContent=failed===0?'Healthy':'Attention';
  state.className=failed===0?'owner-health-good':'owner-health-bad';

  host.innerHTML=results.map(function(item){
    return '<div class="owner-health-row '+(item.ok?'pass':'fail')+'">'+
      '<span class="owner-health-icon">'+(item.ok?'✓':'!')+'</span>'+
      '<div><strong>'+esc(item.name)+'</strong><small>'+esc(item.detail)+'</small></div>'+
      '<span class="owner-health-badge">'+(item.ok?'PASS':'FAIL')+'</span>'+
    '</div>';
  }).join('');
}

async function healthFetch(path,options){
  var response=await fetch(path,Object.assign({
    credentials:'same-origin',
    cache:'no-store',
    redirect:'follow'
  },options||{}));
  return response;
}

async function runWebsiteHealthCheck(){
  var button=document.getElementById('runWebsiteHealth');
  var message=document.getElementById('websiteHealthMessage');
  var progress=document.getElementById('websiteHealthProgress');
  var results=[];

  if(!adminKey){
    setMessage(message,'Owner Console must be unlocked first.','error');
    return;
  }

  button.disabled=true;
  progress.hidden=false;
  document.getElementById('websiteHealthState').textContent='Running';
  document.getElementById('websiteHealthState').className='owner-health-running';
  setMessage(message,'Running safe production checks…');

  try{
    var routes=[
      ['Homepage','/'],
      ['Contact','/contact'],
      ['Order Status','/order-status'],
      ['Blueberry Mint','/flavours/blueberry-mint'],
      ['Miami Mint','/flavours/miami-mint'],
      ['Blue Razz Ice','/flavours/blue-razz-ice'],
      ['Strawberry Kiwi Ice','/flavours/strawberry-kiwi-ice'],
      ['Watermelon Ice','/flavours/watermelon-ice'],
      ['robots.txt','/robots.txt'],
      ['sitemap.xml','/sitemap.xml']
    ];

    for(var i=0;i<routes.length;i++){
      try{
        var routeResponse=await healthFetch(routes[i][1]);
        results.push(healthResult(routes[i][0],routeResponse.ok,'HTTP '+routeResponse.status));
      }catch(e){
        results.push(healthResult(routes[i][0],false,e.message));
      }
    }

    // Protected Owner API health: proves the current owner session can reach
    // the established protected admin path.
    try{
      var ownerHealth=await api({action:'admin_bank_confirmation_health'});
      results.push(healthResult(
        'Protected Owner API',
        !!ownerHealth.ready,
        ownerHealth.ready?'Authenticated admin API ready':'Admin API reported not ready'
      ));
    }catch(e){
      results.push(healthResult('Protected Owner API',false,e.message));
    }

    // Public live stock check. v35.11.4 self-healing remains authoritative.
    try{
      var stockResponse=await healthFetch('/api/zoho',{
        method:'POST',
        headers:{'Content-Type':'application/json'},
        body:JSON.stringify({action:'availability'})
      });
      var stockData=null;
      try{stockData=await stockResponse.json();}catch(_){}
      var required=['Blueberry Mint','Miami Mint','Blue Razz Ice','Strawberry Kiwi Ice','Watermelon Ice'];
      var mapped=stockData&&stockData.success&&stockData.availability&&required.every(function(name){
        return Object.prototype.hasOwnProperty.call(stockData.availability,name);
      });
      var stockSummary='';
      if(mapped){
        stockSummary=required.map(function(name){
          var item=stockData.availability[name]||{};
          return name+': '+Number(item.stock||0);
        }).join(' · ');
      }
      results.push(healthResult(
        'Zoho live availability',
        stockResponse.ok&&mapped,
        stockResponse.ok&&mapped?'HTTP 200 · '+stockSummary:'HTTP '+stockResponse.status
      ));
    }catch(e){
      results.push(healthResult('Zoho live availability',false,e.message));
    }

    // Homepage marketing link checks.
    try{
      var home=await healthFetch('/');
      var homeText=await home.text();
      var flavourLinks=[
        ['Blueberry Mint card link','/flavours/blueberry-mint'],
        ['Miami Mint card link','/flavours/miami-mint'],
        ['Blue Razz Ice card link','/flavours/blue-razz-ice'],
        ['Strawberry Kiwi Ice card link','/flavours/strawberry-kiwi-ice'],
        ['Watermelon Ice card link','/flavours/watermelon-ice']
      ];
      flavourLinks.forEach(function(entry){
        results.push(healthResult(entry[0],homeText.indexOf(entry[1])!==-1,entry[1]));
      });
      var versionedScript=/script\.js\?v=[^"'\s<]+/i.test(homeText);
      results.push(healthResult('Homepage versioned script',versionedScript,versionedScript?'Cache-busted script reference found':'Versioned script reference missing'));
    }catch(e){
      results.push(healthResult('Homepage marketing links',false,e.message));
    }

    // Flavour-page -> Shop handoff checks.
    var handoffs=[
      ['blueberry-mint','Blueberry Mint'],
      ['miami-mint','Miami Mint'],
      ['blue-razz-ice','Blue Razz Ice'],
      ['strawberry-kiwi-ice','Strawberry Kiwi Ice'],
      ['watermelon-ice','Watermelon Ice']
    ];

    for(var j=0;j<handoffs.length;j++){
      try{
        var slug=handoffs[j][0];
        var label=handoffs[j][1];
        var flavourPage=await healthFetch('/flavours/'+slug);
        var flavourText=await flavourPage.text();
        var expected='/?flavour='+slug+'#buy-now';
        results.push(healthResult(label+' Shop handoff',flavourText.indexOf(expected)!==-1,expected));
      }catch(e){
        results.push(healthResult(handoffs[j][1]+' Shop handoff',false,e.message));
      }
    }

    renderWebsiteHealth(results);
    var failed=results.filter(function(x){return !x.ok;}).length;
    if(failed===0){
      setMessage(message,'All '+results.length+' website health checks passed.','ok');
    }else{
      setMessage(message,failed+' of '+results.length+' checks require attention. Review the failed rows before making a deployment.','error');
    }
  }finally{
    progress.hidden=true;
    button.disabled=false;
  }
}

var websiteHealthButton=document.getElementById('runWebsiteHealth');
if(websiteHealthButton)websiteHealthButton.addEventListener('click',runWebsiteHealthCheck);

var stored=getStoredKey();
if(stored){
  adminKey=stored;
  keyInput.value=stored;
  unlock();
}


/* VESTIGE_OWNER_ANALYTICS_V35_10_0B
   Runs inside the existing secure owner-console closure, so it reuses
   the same authenticated in-memory adminKey that successfully unlocks /api/zoho. */
async function refreshConversionAnalytics(){
  if(!adminKey){
    var lockedList=document.getElementById('analyticsFlavourList');
    if(lockedList)lockedList.textContent='Unlock the Owner Console to load analytics.';
    return;
  }

  var button=document.getElementById('refreshAnalytics');
  if(button)button.disabled=true;

  try{
    var response=await fetch('/api/analytics',{
      method:'POST',
      headers:{
        'Content-Type':'application/json',
        'X-Vestige-Payment-Admin-Key':adminKey
      },
      credentials:'same-origin',
      cache:'no-store',
      body:JSON.stringify({action:'admin_summary',days:30})
    });

    var ct=(response.headers.get('content-type')||'').toLowerCase();
    var data=ct.indexOf('application/json')!==-1?await response.json():{};

    if(!response.ok){
      var err=new Error(data.message||('Analytics request failed ('+response.status+').'));
      err.status=response.status;
      throw err;
    }

    function put(id,value){
      var el=document.getElementById(id);
      if(el)el.textContent=value;
    }

    put('analyticsCheckoutStarts',String(data.checkoutStarts||0));
    put('analyticsPaymentClaims',String(data.paymentClaims||0));
    put('analyticsConfirmedOrders',String(data.confirmedOrders||0));
    put('analyticsRevenue','R'+Number(data.confirmedRevenue||0).toFixed(2));
    put('analyticsClaimRate',Number(data.paymentClaimPercent||0).toFixed(1)+'% claimed');
    put('analyticsConversionRate',Number(data.checkoutConversionPercent||0).toFixed(1)+'% conversion');
    put('analyticsAov','AOV R'+Number(data.averageOrderValue||0).toFixed(2));

    var list=document.getElementById('analyticsFlavourList');
    if(list){
      var rows=Array.isArray(data.flavourSelections)?data.flavourSelections:[];
      if(!rows.length){
        list.textContent='No flavour selections recorded yet.';
      }else{
        list.innerHTML=rows.slice(0,8).map(function(r){
          return '<div><span>'+esc(r.name||'')+'</span><strong>'+Number(r.count||0)+'</strong></div>';
        }).join('');
      }
    }
  }catch(e){
    var list=document.getElementById('analyticsFlavourList');
    if(list){
      list.textContent=e&&e.status===401
        ? 'Analytics authentication failed. Lock and unlock the Owner Console, then try again.'
        : 'Analytics unavailable: '+(e&&e.message?e.message:'Unknown error.');
    }
  }finally{
    if(button)button.disabled=false;
  }
}



function populateStockAdjustmentOptions(stock){
  var select=document.getElementById('stockAdjustmentFlavour');
  if(!select)return;
  var selected=String(select.value||'');
  var groups={
    'BC10000':document.createElement('optgroup'),
    'ELFA MASTER':document.createElement('optgroup'),
    'ELFA PRO':document.createElement('optgroup')
  };
  Object.keys(groups).forEach(function(family){groups[family].label=family;});
  var labels=Object.keys(stock||{}).sort(function(a,b){return a.localeCompare(b);});
  var count=0;
  labels.forEach(function(label){
    var row=stock[label]||{};
    var family=String(row.productFamily||'');
    if(!Object.prototype.hasOwnProperty.call(groups,family))return;
    var variant=String(row.variant||label.replace(/^BC10000\\s*[·-]\\s*/,'')).trim();
    if(!variant)return;
    var value=family==='BC10000'?variant:label;
    var option=document.createElement('option');
    option.value=value;
    option.textContent=family==='BC10000'?'BC10000 · '+variant:label;
    if(!row.itemId){
      option.disabled=true;
      option.textContent+=' — Zoho item mapping unavailable';
    }
    groups[family].appendChild(option);
    count++;
  });
  select.replaceChildren();
  var placeholder=document.createElement('option');
  placeholder.value='';
  placeholder.textContent=count?'Select product':'No configured inventory products returned';
  select.appendChild(placeholder);
  ['BC10000','ELFA MASTER','ELFA PRO'].forEach(function(family){
    if(groups[family].children.length)select.appendChild(groups[family]);
  });
  if(selected&&Array.from(select.options).some(function(option){return option.value===selected&&!option.disabled;})){
    select.value=selected;
  }
}
var stockAdjustmentPreviewState=null;
function stockAdjustmentPayload(){
  return {
    flavour:String(document.getElementById('stockAdjustmentFlavour').value||''),
    operation:String(document.getElementById('stockAdjustmentOperation').value||''),
    quantity:Number(document.getElementById('stockAdjustmentQuantity').value||0),
    reason:String(document.getElementById('stockAdjustmentReason').value||''),
    note:String(document.getElementById('stockAdjustmentNote').value||'').trim()
  };
}
function clearStockAdjustmentPreview(){
  stockAdjustmentPreviewState=null;
  var panel=document.getElementById('stockAdjustmentPreview');if(panel)panel.hidden=true;
  var apply=document.getElementById('applyStockAdjustment');if(apply)apply.disabled=true;
  var confirmInput=document.getElementById('stockAdjustmentConfirmation');if(confirmInput)confirmInput.value='';
}
function renderStockAdjustmentPreview(preview){
  stockAdjustmentPreviewState=preview||null;
  var panel=document.getElementById('stockAdjustmentPreview');panel.hidden=false;
  document.getElementById('stockAdjZohoStock').textContent=String(Number(preview.zohoStock||0));
  document.getElementById('stockAdjReserved').textContent=String(Number(preview.websiteReserved||0));
  document.getElementById('stockAdjExcluded').textContent=String(Number(preview.ownerExcludedBefore||0));
  document.getElementById('stockAdjSellableAfter').textContent=String(Number(preview.sellableAfter||0));
  document.getElementById('stockAdjustmentConfirmationRequired').textContent=preview.confirmationRequired||'—';
  document.getElementById('stockAdjustmentSummary').textContent=(preview.operation==='remove'?'Remove ':'Return ')+preview.quantity+' unit(s) '+(preview.operation==='remove'?'from':'to')+' sale. Sellable stock '+preview.sellableBefore+' → '+preview.sellableAfter+'. Zoho stock remains '+preview.zohoStock+'.';
  document.getElementById('stockAdjustmentConfirmation').value='';
  document.getElementById('applyStockAdjustment').disabled=false;
}
async function previewStockAdjustment(){
  var button=document.getElementById('previewStockAdjustment');button.disabled=true;
  setMessage(document.getElementById('stockAdjustmentMessage'),'Checking live stock and building preview…');
  try{
    var payload=stockAdjustmentPayload();payload.action='admin_preview_stock_adjustment';
    var result=await api(payload);
    renderStockAdjustmentPreview(result.preview||{});
    setMessage(document.getElementById('stockAdjustmentMessage'),'Preview ready. Confirm the exact adjustment below.','ok');
  }catch(e){clearStockAdjustmentPreview();setMessage(document.getElementById('stockAdjustmentMessage'),e.message,'error');}
  finally{button.disabled=false;}
}
async function applyStockAdjustment(){
  if(!stockAdjustmentPreviewState)return;
  var confirmation=String(document.getElementById('stockAdjustmentConfirmation').value||'').trim().toUpperCase();
  if(confirmation!==String(stockAdjustmentPreviewState.confirmationRequired||'').toUpperCase()){
    setMessage(document.getElementById('stockAdjustmentMessage'),'Type the exact confirmation phrase shown in the preview.','error');return;
  }
  var button=document.getElementById('applyStockAdjustment');button.disabled=true;
  setMessage(document.getElementById('stockAdjustmentMessage'),'Applying stock adjustment…');
  try{
    var payload=stockAdjustmentPayload();
    payload.action='admin_apply_stock_adjustment';
    payload.confirmation=confirmation;
    payload.previewFingerprint=stockAdjustmentPreviewState.previewFingerprint;
    var result=await api(payload);
    setMessage(document.getElementById('stockAdjustmentMessage'),result.message||'Stock adjustment applied.','ok');
    clearStockAdjustmentPreview();
    await refreshDashboard(true);
  }catch(e){setMessage(document.getElementById('stockAdjustmentMessage'),e.message,'error');button.disabled=false;}
}
var refreshProductPricingButton=document.getElementById('refreshProductPricing');
if(refreshProductPricingButton)refreshProductPricingButton.addEventListener('click',function(){refreshProductPricing(false);});
var previewProductPriceSyncButton=document.getElementById('previewProductPriceSync');
if(previewProductPriceSyncButton)previewProductPriceSyncButton.addEventListener('click',previewProductPriceSync);
var applyProductPriceSyncButton=document.getElementById('applyProductPriceSync');
if(applyProductPriceSyncButton)applyProductPriceSyncButton.addEventListener('click',applyProductPriceSync);

var previewStockAdjustmentButton=document.getElementById('previewStockAdjustment');
if(previewStockAdjustmentButton)previewStockAdjustmentButton.addEventListener('click',previewStockAdjustment);
var applyStockAdjustmentButton=document.getElementById('applyStockAdjustment');
if(applyStockAdjustmentButton)applyStockAdjustmentButton.addEventListener('click',applyStockAdjustment);
['stockAdjustmentFlavour','stockAdjustmentOperation','stockAdjustmentQuantity','stockAdjustmentReason','stockAdjustmentNote'].forEach(function(id){
  var el=document.getElementById(id);if(el)el.addEventListener('change',clearStockAdjustmentPreview);
});

var testResetPreviewState=null;
function renderTestResetPreview(preview){
  testResetPreviewState=preview||null;
  var panel=document.getElementById('testResetPreview');
  if(!panel)return;
  panel.hidden=false;
  var protectedRefs=Array.isArray(preview.protectedReferences)?preview.protectedReferences:[];
  var tests=Array.isArray(preview.testOrders)?preview.testOrders:[];
  document.getElementById('testResetProtectedCount').textContent=String(protectedRefs.length);
  document.getElementById('testResetCandidateCount').textContent=String(tests.length);
  document.getElementById('testResetNextReference').textContent=preview.nextReference||'—';
  document.getElementById('testResetConfirmationRequired').textContent=preview.confirmationRequired||'—';
  document.getElementById('testResetDetail').textContent='Protected references: '+(protectedRefs.length?protectedRefs.join(', '):'none')+'. Calculated next website reference: '+(preview.nextReference||'unavailable')+'.';
  var host=document.getElementById('testResetCandidates');
  host.innerHTML=tests.length
    ? '<table class="owner-table"><thead><tr><th>Reference</th><th>State</th><th>Checkout</th></tr></thead><tbody>'+tests.map(function(row){return '<tr><td><strong>'+esc(row.paymentReference)+'</strong></td><td>'+esc(stateLabel(row.state))+'</td><td>'+esc(row.checkoutId)+'</td></tr>';}).join('')+'</tbody></table>'
    : '<p class="owner-audit-help">No eligible website test orders were detected.</p>';
  var blockers=Array.isArray(preview.blockers)?preview.blockers:[];
  var blockerHost=document.getElementById('testResetBlockers');
  blockerHost.textContent=blockers.join(' ');
  blockerHost.hidden=!blockers.length;
  var confirmation=document.getElementById('testResetConfirmation');
  confirmation.value='';
  var apply=document.getElementById('applyTestReset');
  apply.disabled=!preview.canApply;
}
async function previewTestOrderReset(){
  var button=document.getElementById('previewTestReset');
  button.disabled=true;
  setMessage(document.getElementById('testResetMessage'),'Building read-only cleanup preview…');
  try{
    var result=await api({action:'admin_preview_test_order_reset'});
    renderTestResetPreview(result.preview||{});
    setMessage(document.getElementById('testResetMessage'),result.preview&&result.preview.canApply?'Preview ready. Verify every candidate before applying.':'Preview complete. No cleanup can be applied until all safety gates pass.',result.preview&&result.preview.canApply?'ok':'');
  }catch(e){
    setMessage(document.getElementById('testResetMessage'),e.message,'error');
  }finally{button.disabled=false;}
}
async function applyTestOrderReset(){
  if(!testResetPreviewState||!testResetPreviewState.canApply)return;
  var confirmation=String(document.getElementById('testResetConfirmation').value||'').trim().toUpperCase();
  if(confirmation!==String(testResetPreviewState.confirmationRequired||'').toUpperCase()){
    setMessage(document.getElementById('testResetMessage'),'Type the exact confirmation phrase shown by the preview.','error');return;
  }
  if(!window.confirm('Permanently delete only the eligible website test records shown in this preview and reset the internal website reference sequence? Zoho Books will not be changed.'))return;
  var button=document.getElementById('applyTestReset');button.disabled=true;
  setMessage(document.getElementById('testResetMessage'),'Applying verified website test-order cleanup…');
  try{
    var result=await api({action:'admin_apply_test_order_reset',confirmation:confirmation,previewFingerprint:testResetPreviewState.previewFingerprint});
    setMessage(document.getElementById('testResetMessage'),result.message||('Cleanup complete. Next website reference: '+result.nextReference+'.'),'ok');
    await previewTestOrderReset();
    await refreshDashboard(true);
  }catch(e){setMessage(document.getElementById('testResetMessage'),e.message,'error');}
  finally{button.disabled=false;}
}
var previewResetButton=document.getElementById('previewTestReset');
if(previewResetButton)previewResetButton.addEventListener('click',previewTestOrderReset);
var applyResetButton=document.getElementById('applyTestReset');
if(applyResetButton)applyResetButton.addEventListener('click',applyTestOrderReset);

var analyticsRefreshButton=document.getElementById('refreshAnalytics');
if(analyticsRefreshButton){
  analyticsRefreshButton.addEventListener('click',refreshConversionAnalytics);
}

// Load analytics only AFTER the normal owner unlock has succeeded.
// We watch the existing protected console panel state without storing
// or exposing the key anywhere else.
if(consolePanel && 'MutationObserver' in window){
  var analyticsPanelWasHidden=consolePanel.hidden;
  new MutationObserver(function(){
    if(analyticsPanelWasHidden!==consolePanel.hidden){
      analyticsPanelWasHidden=consolePanel.hidden;
      if(!consolePanel.hidden && adminKey){
        refreshConversionAnalytics();
      }
    }
  }).observe(consolePanel,{attributes:true,attributeFilter:['hidden']});
}

})();
