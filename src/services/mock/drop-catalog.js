// Mock da task 44: catálogo do Drop e transferência de estoque, nas mesmas rotas e
// com as mesmas regras do back (DropCatalogController, DropStockTransferController,
// DropCommerceDbContext.Contracts). A transferência e a devolução "concluem" na
// segunda leitura do catálogo, para a tela exercitar o estado intermediário
// (no back, um worker conclui em até ~30 s).

const PRODUCT_LIMIT = 100;
const READS_TO_FINISH = 2;

// Mesma regra de DropEventPublication.IsPublished. Aceita entidade ou comando (statusId).
export const isPublishedEvent = (e, now = Date.now()) => {
  const status = Number(e.dropEventStatusId ?? e.statusId);
  return !e.isDeleted && Date.parse(e.dropEndsAt) > now && status !== 7 && status !== 8 && (e.isPublic || status !== 1);
};

const sellable = (c) => c && !c.isDeleted && !c.isContractBlocked && !c.isReturning && !c.isReturned
  && (c.storeProductId == null || c.sourceExportId != null);

export function createDropCatalogMock({ data, raw, problem, nowIso, contractRevision }) {
  const catalog = () => data()['drop/catalog-products'];
  const nextId = (rows) => rows.reduce((max, r) => Math.max(max, r.id), 0) + 1;
  const transfers = new Map(); // idempotencyKey -> { productId, export }

  // Público: sem os campos internos do mock.
  const view = (c) => {
    const visible = { ...c, variants: c.variants.map((v) => ({ ...v })) };
    delete visible.pendingReads;
    return visible;
  };

  // Conclui o que estava em andamento (o worker do back).
  const tick = () => {
    const d = data();
    catalog().forEach((c) => {
      if (!c.pendingReads) return;
      c.pendingReads -= 1;
      if (c.pendingReads > 0) return;
      if (c.isReturning) {
        // Saldo livre volta para o produto arquivado da vitrine.
        c.variants.forEach((v) => {
          const target = d['store/product-variants'].find((sv) => sv.id === v.sourceVariantId);
          if (target) target.stockQuantity += v.quantityOnHand - v.quantityReserved;
          v.quantityOnHand = v.quantityReserved;
        });
        const product = d['store/products'].find((p) => p.id === c.storeProductId);
        if (product) product.isTransferredToDrop = false;
        Object.assign(c, { isReturning: false, isReturned: true, updatedAt: nowIso() });
      } else {
        Object.assign(c, { sourceExportId: crypto.randomUUID(), updatedAt: nowIso() });
      }
    });
  };

  const participations = () => data()['drop/drop-products'].filter((p) => !p.isDeleted);
  const eventOf = (id) => data()['drop/drop-events'].find((e) => e.id === id);

  const usage = () => {
    const rows = catalog().filter((c) => !c.isDeleted);
    const published = participations().filter((p) => p.isActive && p.catalogProductId && eventOf(p.dropEventId)
      && isPublishedEvent(eventOf(p.dropEventId)));
    return {
      contractRevision: contractRevision(), allowsDrop: true, productLimit: PRODUCT_LIMIT,
      catalogTotal: rows.length, canCreate: rows.length < PRODUCT_LIMIT,
      publishedPrincipalEvents: new Set(published.map((p) => `${p.dropEventId}:${p.catalogProductId}`)).size,
      blockedParticipations: participations().filter((p) => p.isContractBlocked).length,
      awaitingStockTransfer: rows.filter((c) => c.storeProductId != null && c.sourceExportId == null && !c.isReturned).length,
      transferringStock: rows.filter((c) => c.isReturning).length,
    };
  };

  const transfer = (productId, body) => {
    const d = data();
    const key = String(body?.idempotencyKey ?? '').trim();
    const previous = transfers.get(key);
    if (previous) {
      if (previous.productId !== productId) return problem(409, 'DropStock.IdempotencyConflict', 'A chave foi usada em outro produto.');
      return raw(previous.export, 202);
    }
    if (Number(body?.expectedContractRevision) !== contractRevision()) {
      return problem(409, 'DropStock.ContractChanged', 'Atualize o plano e a revisão antes de transferir.');
    }
    const product = d['store/products'].find((p) => p.id === productId && !p.isDeleted);
    if (!product) return problem(404, 'DropStock.ProductNotFound', 'Produto não encontrado.');
    if (product.isActive || product.isTransferredToDrop) {
      return problem(409, 'DropStock.ArchiveFirst', 'Arquive o produto e conclua a transferência anterior antes de transferir.');
    }
    const variants = d['store/product-variants'].filter((v) => v.productId === productId);
    if (variants.some((v) => v.reservedQuantity !== 0 || v.stockQuantity < 0)) {
      return problem(409, 'DropStock.StockInUse', 'Há reservas ou saldo incompatível com a transferência.');
    }
    const operationId = crypto.randomUUID();
    const exported = variants.map((v) => ({
      sourceVariantId: v.id, sku: v.sku, optionsJson: JSON.stringify(v.attributes ?? {}),
      price: v.priceOverride ?? product.price, quantity: v.stockQuantity,
    }));
    variants.forEach((v) => { v.stockQuantity = 0; });
    product.isTransferredToDrop = true;
    product.updatedAt = nowIso();

    // Reaproveita o principal devolvido antes (DropCatalogProduct.Import), como o back.
    const existing = catalog().find((c) => c.storeProductId === productId && c.isReturned && !c.isDeleted);
    const fields = {
      name: product.name, description: product.description, sourceExportId: null, isReturning: false, isReturned: false,
      pendingReads: READS_TO_FINISH, updatedAt: nowIso(),
    };
    const variantRows = (catalogProductId, startId) => exported.map((v, i) => ({
      id: startId + i, catalogProductId, sku: v.sku, optionsJson: v.optionsJson, price: v.price,
      quantityOnHand: v.quantity, quantityReserved: 0, sourceVariantId: v.sourceVariantId,
    }));
    const variantStart = nextId(catalog().flatMap((c) => c.variants));
    if (existing) {
      Object.assign(existing, fields, { variants: variantRows(existing.id, variantStart) });
    } else {
      const id = nextId(catalog());
      catalog().push({
        id, enterpriseId: product.enterpriseId, storeProductId: productId, isContractBlocked: false, isDeleted: false,
        deletedAt: null, sourceVariantIdsJson: JSON.stringify(variants.map((v) => v.id)), createdAt: nowIso(),
        ...fields, variants: variantRows(id, variantStart),
      });
    }
    const response = { operationId, enterpriseId: product.enterpriseId, productId, name: product.name, description: product.description, variants: exported };
    transfers.set(key, { productId, export: response });
    return raw(response, 202);
  };

  const associate = (id, body) => {
    const c = catalog().find((x) => x.id === id && !x.isDeleted);
    if (!c) return problem(404, 'DropCatalog.NotFound', 'Produto DROP não encontrado.');
    if (!sellable(c)) return problem(409, 'DropCatalog.Unavailable', 'O produto está bloqueado ou aguarda a transferência coordenada de estoque.');
    const ev = eventOf(Number(body?.dropEventId));
    if (!ev || ev.isDeleted) return problem(404, 'Drop.NotFound', 'Evento não encontrado.');
    const max = Number(body?.maxPerCustomer);
    const existing = participations().find((p) => p.dropEventId === ev.id && p.catalogProductId === c.id);
    if (existing) {
      if (existing.maxPerCustomer !== max) return problem(409, 'DropCatalog.AssociationExists', 'A participação já existe com outro limite de compra.');
      return raw(existing);
    }
    const available = c.variants.reduce((s, v) => s + v.quantityOnHand - v.quantityReserved, 0);
    if (available <= 0 || !(max >= 1)) return problem(400, 'DropCatalog.InvalidAllocation', 'Informe estoque positivo e limite de compra válido.');
    const rows = data()['drop/drop-products'];
    const participation = {
      // BindCatalog: a participação aponta para a origem do principal (null se criado no Drop).
      id: nextId(rows), dropEventId: ev.id, productId: c.storeProductId ?? null, catalogProductId: c.id, sku: c.variants[0].sku,
      unitsAllocated: available, unitsSold: 0, maxPerCustomer: max, price: Math.min(...c.variants.map((v) => v.price)),
      isActive: true, isContractBlocked: false, isDeleted: false, deletedAt: null, createdAt: nowIso(), updatedAt: null,
    };
    rows.push(participation);
    return raw(participation);
  };

  const returnToStore = (id) => {
    const c = catalog().find((x) => x.id === id && !x.isDeleted);
    if (!c) return problem(404, 'DropCatalog.NotFound', 'Produto DROP não encontrado.');
    if (c.storeProductId == null || c.sourceExportId == null || c.isReturning || c.isReturned) {
      return problem(409, 'DropCatalog.ReturnUnavailable', 'O produto não possui transferência disponível para retorno.');
    }
    const now = Date.now();
    const busy = participations().some((p) => p.catalogProductId === c.id && eventOf(p.dropEventId)
      && !eventOf(p.dropEventId).isDeleted && Date.parse(eventOf(p.dropEventId).dropEndsAt) > now
      && ![7, 8].includes(eventOf(p.dropEventId).dropEventStatusId));
    if (busy) return problem(409, 'DropCatalog.ReturnBlocked', 'O produto participa de um evento ativo ou futuro.');
    if (c.variants.some((v) => v.quantityReserved > 0)) return problem(409, 'DropCatalog.ReturnBlocked', 'Há reservas em aberto neste produto.');
    Object.assign(c, { isReturning: true, pendingReads: READS_TO_FINISH, updatedAt: nowIso() });
    return raw({ operationId: crypto.randomUUID(), catalogProductId: c.id }, 202);
  };

  // Guarda do DropCommerceDbContext para o CRUD de eventos e participações.
  const guardCrud = (resource, action, body) => {
    if (resource === 'drop-products' && (action === 'add' || action === 'add-range')) {
      return problem(409, 'DropCatalog.CatalogRequired', 'Cadastre o principal e associe-o ao evento pelo catálogo DROP.');
    }
    if (resource !== 'drop-events' || (action !== 'add' && action !== 'update')) return null;
    if (!body || !isPublishedEvent(body)) return null;
    const hasProduct = action === 'update' && participations().some((p) => p.dropEventId === Number(body.id) && p.isActive
      && !p.isContractBlocked && sellable(catalog().find((c) => c.id === p.catalogProductId)));
    return hasProduct ? null : problem(409, 'DropCatalog.ProductsRequired', 'Adicione produtos próprios com estoque antes de publicar o evento.');
  };

  return {
    guardCrud,
    route(service, method, path, body, query) {
      if (service === 'store') {
        const m = path.match(/^products\/(\d+)\/drop-stock-transfer$/);
        return m && method === 'POST' ? transfer(Number(m[1]), body) : null;
      }
      if (!path.startsWith('drop-catalog/')) return null;
      const rest = path.slice('drop-catalog/'.length);
      if (rest === 'usage' && method === 'GET') return raw(usage());
      if (rest === 'products' && method === 'GET') {
        tick();
        const afterId = Number(query.get('afterId')) || 0;
        return raw(catalog().filter((c) => c.id > afterId).sort((a, b) => a.id - b.id).slice(0, 50).map(view));
      }
      const events = rest.match(/^products\/(\d+)\/events$/);
      if (events && method === 'POST') return associate(Number(events[1]), body);
      const back = rest.match(/^products\/(\d+)\/return-to-store$/);
      if (back && method === 'POST') return returnToStore(Number(back[1]));
      return null;
    },
  };
}
