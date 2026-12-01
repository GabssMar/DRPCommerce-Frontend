import { DROP_BASE, STORE_BASE } from './config';
import { request } from './http';
import { REALMS } from './session';

// Task 44 · Catálogo do Drop e transferência de estoque (FluxoComercial.md no back).
//
// Um produto é da vitrine OU do Drop, nunca dos dois. O evento só conta produtos do
// catálogo do Drop: criados lá ou transferidos da vitrine (o back confere
// `storeProductId` sem `sourceExportId` = "aguardando transferência").
//
//   GET  drop-catalog/usage                          cotas e revisão do contrato
//   GET  drop-catalog/products?afterId=              até 50 por página, com variants[]
//   POST drop-catalog/products/{id}/events           { dropEventId, maxPerCustomer } — aloca TODO o saldo livre
//   POST drop-catalog/products/{id}/return-to-store  202, assíncrono
//   POST products/{id}/drop-stock-transfer (Store)   { idempotencyKey, expectedContractRevision } → 202
//
// Transferência e devolução terminam num worker do back (~30 s).

const realm = REALMS.backoffice;
const opts = (body) => ({ realm, body });
const drop = (path) => `${DROP_BASE}/drop-catalog/${path}`;

export const getDropCatalogUsage = () => request('GET', drop('usage'), opts());

const PAGE_SIZE = 50;
export const listDropCatalogPage = (afterId = null) =>
  request('GET', drop(`products${afterId ? `?afterId=${afterId}` : ''}`), opts());

// O catálogo inteiro, página a página (o back devolve no máximo 50 por vez).
export const listDropCatalog = async () => {
  const all = [];
  let afterId = null;
  for (;;) {
    const page = (await listDropCatalogPage(afterId)) ?? [];
    all.push(...page);
    if (page.length < PAGE_SIZE) return all.filter((p) => !p.isDeleted);
    afterId = page[page.length - 1].id;
  }
};

export const associateCatalogProduct = (catalogProductId, { dropEventId, maxPerCustomer }) =>
  request('POST', drop(`products/${catalogProductId}/events`), opts({ dropEventId, maxPerCustomer }));

export const returnCatalogProductToStore = (catalogProductId) =>
  request('POST', drop(`products/${catalogProductId}/return-to-store`), opts());

export const transferProductToDrop = (storeProductId, { idempotencyKey, expectedContractRevision }) =>
  request('POST', `${STORE_BASE}/products/${storeProductId}/drop-stock-transfer`, opts({ idempotencyKey, expectedContractRevision }));

// ------------------------------------------------------------ leituras ---

export const freeStockOf = (product) =>
  (product.variants ?? []).reduce((sum, v) => sum + (v.quantityOnHand ?? 0) - (v.quantityReserved ?? 0), 0);

// Mesma regra do back (DropCommerceDbContext.Contracts): só estes contam para publicar.
export const isSellable = (product) => !product.isDeleted && !product.isContractBlocked && !product.isReturning
  && !product.isReturned && (product.storeProductId == null || product.sourceExportId != null);

// Estado mostrado na tela. "Transferindo" = veio da vitrine e o worker ainda não importou.
export const catalogState = (product) => {
  if (product.isContractBlocked) return { label: 'Bloqueado pelo plano', tone: 'waiting' };
  if (product.isReturning) return { label: 'Devolvendo', tone: 'scheduled' };
  if (product.isReturned) return { label: 'Devolvido à vitrine', tone: 'done' };
  if (product.storeProductId != null && product.sourceExportId == null) return { label: 'Transferindo', tone: 'scheduled' };
  if (freeStockOf(product) <= 0) return { label: 'Sem saldo', tone: 'done' };
  return { label: 'Disponível', tone: 'success' };
};

export const isPending = (product) => product.isReturning
  || (product.storeProductId != null && product.sourceExportId == null && !product.isReturned);

// Mensagens próprias para os 409 da transferência (StartDropStockTransferCommandHandler).
export const TRANSFER_MESSAGES = {
  'DropStock.ContractChanged': 'O plano mudou desde que você abriu esta confirmação. Confira e confirme de novo.',
  'DropStock.ArchiveFirst': 'O produto precisa estar arquivado e sem outra transferência em andamento.',
  'DropStock.StockInUse': 'Há unidades reservadas ou saldo fora dos limites do Drop. Libere as reservas e tente de novo.',
  'DropStock.PendingOperations': 'Resolva as reservas, os pedidos em andamento e os pagamentos pendentes deste produto antes de transferir.',
  'DropStock.InvalidCatalog': 'O nome ou a descrição passam do limite do catálogo do Drop. Ajuste e tente de novo.',
  'DropStock.IdempotencyConflict': 'Esta confirmação já foi usada em outro produto. Feche e abra de novo.',
};
