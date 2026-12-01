<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { AlertCircle, ArrowLeft, Link2, Undo2 } from '@lucide/vue';
import { useAction, useAsync } from '../../composables/useAsync';
import { usePermissions } from '../../composables/usePermissions';
import { href } from '../../router';
import { admin } from '../../services/admin-api';
import {
  associateCatalogProduct, catalogState, freeStockOf, getDropCatalogUsage, isPending, isSellable,
  listDropCatalog, returnCatalogProductToStore,
} from '../../services/drop-catalog-api';
import { brl, formatNumber } from '../../services/format';
import LoadState from '../ui/LoadState.vue';
import ModalDialog from '../ui/ModalDialog.vue';

// Task 44 · Catálogo do Drop (#/admin/drops/catalogo). Os produtos chegam aqui pela
// transferência no catálogo da loja. Daqui eles entram nos eventos (a associação aloca
// todo o saldo livre) e voltam para a vitrine quando não estão em drop ativo ou futuro.
defineProps({ params: { type: Object, default: () => ({}) } });

const { can, denied } = usePermissions();

const data = useAsync(async () => {
  const [catalog, usage, events, participations] = await Promise.all([
    listDropCatalog(), getDropCatalogUsage(), admin.dropEvents.getAll(), admin.dropProducts.getAll(),
  ]);
  return {
    catalog, usage,
    events: events.filter((e) => !e.isDeleted),
    participations: participations.filter((p) => !p.isDeleted),
  };
});

const catalog = computed(() => data.data.value?.catalog ?? []);
const usage = computed(() => data.data.value?.usage ?? null);
const events = computed(() => data.data.value?.events ?? []);
const participations = computed(() => data.data.value?.participations ?? []);

// Evento que ainda vai acontecer ou está acontecendo (inclusive rascunho futuro).
const isOpenEvent = (e) => e && Date.parse(e.dropEndsAt) > Date.now() && e.dropEventStatusId !== 7 && e.dropEventStatusId !== 8;
const eventById = (id) => events.value.find((e) => e.id === id);
const eventsOf = (product) => [...new Set(participations.value
  .filter((p) => p.catalogProductId === product.id).map((p) => p.dropEventId))]
  .map(eventById).filter(Boolean);
const openEventsOf = (product) => eventsOf(product).filter(isOpenEvent);

const optionsOf = (variant) => {
  try {
    return Object.values(JSON.parse(variant.optionsJson || '{}')).join(' · ');
  } catch {
    return '';
  }
};

const canReturn = (product) => product.storeProductId != null && product.sourceExportId != null
  && !product.isReturning && !product.isReturned && !openEventsOf(product).length;
const returnHint = (product) => {
  if (product.storeProductId == null) return 'Criado no Drop: não tem produto na vitrine para onde voltar.';
  if (openEventsOf(product).length) return 'Está num drop ativo ou futuro.';
  return undefined;
};

// ---------------------------------------------------------- assincronia ---
// Transferência e devolução terminam num worker do back (~30 s): relê a cada 5 s,
// por no máximo 2 minutos, enquanto houver item em andamento.
const POLL_MS = 5000;
const POLL_LIMIT_MS = 120000;
let timer = null;
let pollStartedAt = 0;
const stopPolling = () => {
  clearTimeout(timer);
  timer = null;
};
const hasPending = computed(() => catalog.value.some(isPending));
watch(hasPending, (pending) => {
  if (!pending) {
    stopPolling();
    return;
  }
  if (!timer) pollStartedAt = Date.now();
  const tick = async () => {
    if (Date.now() - pollStartedAt > POLL_LIMIT_MS) {
      stopPolling();
      return;
    }
    await data.reload();
    timer = hasPending.value ? setTimeout(tick, POLL_MS) : null;
  };
  if (!timer) timer = setTimeout(tick, POLL_MS);
}, { immediate: true });
onBeforeUnmount(stopPolling);

// ------------------------------------------------------------ associar ---
const associating = ref(null); // { product, dropEventId, maxPerCustomer }
const associatedMessage = ref('');
const eventChoices = computed(() => events.value.filter(isOpenEvent));
const openAssociate = (product) => {
  associatedMessage.value = '';
  associate.error.value = null;
  const taken = new Set(eventsOf(product).map((e) => e.id));
  associating.value = {
    product,
    dropEventId: eventChoices.value.find((e) => !taken.has(e.id))?.id ?? '',
    maxPerCustomer: 1,
  };
};
// O back aceita limite ≥ saldo; a tela só avisa (concentração em poucos clientes).
const concentrationWarning = computed(() => {
  const a = associating.value;
  if (!a) return '';
  const free = freeStockOf(a.product);
  return Number(a.maxPerCustomer) >= free
    ? `Com limite de ${formatNumber(a.maxPerCustomer)} por cliente, uma pessoa pode levar todo o saldo (${formatNumber(free)} un.).`
    : '';
});
const associate = useAction(async () => {
  const { product, dropEventId, maxPerCustomer } = associating.value;
  if (!dropEventId) throw new Error('Escolha o drop.');
  if (!(Number(maxPerCustomer) >= 1)) throw new Error('O limite por cliente precisa ser pelo menos 1.');
  await associateCatalogProduct(product.id, { dropEventId: Number(dropEventId), maxPerCustomer: Number(maxPerCustomer) });
  associatedMessage.value = `${product.name} entrou em ${eventById(Number(dropEventId))?.name ?? 'o drop'}.`;
  associating.value = null;
  await data.reload();
});

// ------------------------------------------------------------- devolver ---
const returning = ref(null);
const openReturn = (product) => {
  giveBack.error.value = null;
  returning.value = product;
};
const giveBack = useAction(async () => {
  await returnCatalogProductToStore(returning.value.id);
  returning.value = null;
  await data.reload();
});
</script>

<template>
  <div class="ds-stack--3">
    <a
      class="ds-back-link"
      :href="href('/admin/drops')"
    >
      <ArrowLeft
        :size="16"
        :stroke-width="1.5"
        aria-hidden="true"
      />
      Drops
    </a>
    <div class="ds-cluster ds-cluster--between">
      <h1 class="ds-title ds-title--lg">
        Catálogo do Drop
      </h1>
      <a
        class="ds-btn ds-btn--secondary"
        :href="href('/admin/catalogo')"
      >Transferir da vitrine</a>
    </div>
    <p class="ds-hint">
      Só os produtos deste catálogo podem entrar num drop. Para trazer um produto da loja, use "Transferir para o Drop" no catálogo da vitrine.
    </p>
  </div>

  <LoadState
    :is-loading="data.isLoading.value"
    :error="data.error.value"
    :lines="8"
    @retry="data.reload"
  >
    <template v-if="usage">
      <section class="ds-grid ds-grid--kpi">
        <article class="ds-card ds-stack--2">
          <span class="ds-label-caps">Produtos no Drop</span>
          <div class="ds-stat">
            <div class="ds-stat__value">
              {{ formatNumber(usage.catalogTotal) }}<span class="ds-stat__unit">/ {{ formatNumber(usage.productLimit) }}</span>
            </div>
            <div class="ds-stat__label">
              {{ usage.allowsDrop ? 'limite do plano' : 'o plano atual não inclui o Drop' }}
            </div>
          </div>
        </article>
        <article class="ds-card ds-stack--2">
          <span class="ds-label-caps">Em drops publicados</span>
          <div class="ds-stat">
            <div class="ds-stat__value">
              {{ formatNumber(usage.publishedPrincipalEvents) }}
            </div>
            <div class="ds-stat__label">
              produto × drop publicado ou agendado
            </div>
          </div>
        </article>
        <article class="ds-card ds-stack--2">
          <span class="ds-label-caps">Em andamento</span>
          <div class="ds-stat">
            <div class="ds-stat__value">
              {{ formatNumber(usage.awaitingStockTransfer + usage.transferringStock) }}
            </div>
            <div class="ds-stat__label">
              {{ formatNumber(usage.awaitingStockTransfer) }} chegando · {{ formatNumber(usage.transferringStock) }} voltando à vitrine
            </div>
          </div>
        </article>
      </section>
    </template>

    <p
      v-if="associatedMessage"
      class="ds-hint ds-text-success"
      role="status"
    >
      {{ associatedMessage }}
    </p>

    <div class="ds-card ds-card--flush">
      <LoadState
        :is-empty="!catalog.length"
        empty-text="Nenhum produto no Drop ainda. Transfira um produto do catálogo da vitrine para começar."
        flush
      >
        <template #empty-action>
          <a
            class="ds-btn ds-btn--secondary ds-btn--sm"
            :href="href('/admin/catalogo')"
          >Ir para o catálogo da vitrine</a>
        </template>
        <div class="ds-table-scroll">
          <table
            class="ds-table"
            :aria-busy="data.isRefreshing.value"
          >
            <caption class="ds-sr-only">
              Produtos do catálogo do Drop
            </caption>
            <thead>
              <tr>
                <th scope="col">
                  Produto
                </th>
                <th scope="col">
                  Variações
                </th>
                <th
                  scope="col"
                  class="ds-table__th--numeric"
                >
                  Saldo livre
                </th>
                <th scope="col">
                  Situação
                </th>
                <th scope="col">
                  Drops
                </th>
                <th scope="col">
                  <span class="ds-sr-only">Ações</span>
                </th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="c in catalog"
                :key="c.id"
              >
                <td>
                  <span class="ds-stack--1">
                    <span class="ds-text-medium">{{ c.name }}</span>
                    <span class="ds-text-xs ds-text-secondary">{{ c.storeProductId != null ? 'Da vitrine' : 'Criado no Drop' }}</span>
                  </span>
                </td>
                <td>
                  <ul class="ds-stack--1 ds-text-sm">
                    <li
                      v-for="v in c.variants"
                      :key="v.id"
                    >
                      <span class="ds-mono">{{ v.sku }}</span>
                      <template v-if="optionsOf(v)">
                        · {{ optionsOf(v) }}
                      </template>
                      · {{ brl(v.price) }} · {{ formatNumber(v.quantityOnHand - v.quantityReserved) }} un.
                    </li>
                  </ul>
                </td>
                <td class="ds-table__td--numeric">
                  {{ formatNumber(freeStockOf(c)) }}
                </td>
                <td>
                  <span :class="['ds-badge', `ds-badge--${catalogState(c).tone}`]">{{ catalogState(c).label }}</span>
                </td>
                <td class="ds-text-sm">
                  <span
                    v-if="!eventsOf(c).length"
                    class="ds-text-secondary"
                  >Nenhum</span>
                  <ul
                    v-else
                    class="ds-stack--1"
                  >
                    <li
                      v-for="e in eventsOf(c)"
                      :key="e.id"
                    >
                      <a :href="href(`/admin/drops/${e.id}`)">{{ e.name }}</a>
                    </li>
                  </ul>
                </td>
                <td>
                  <div class="ds-cluster ds-cluster--2">
                    <button
                      type="button"
                      class="ds-btn ds-btn--ghost ds-btn--sm"
                      :disabled="!isSellable(c) || freeStockOf(c) <= 0 || !can('drop.events.manage')"
                      :title="denied('drop.events.manage', 'gerenciar drops') ?? (isSellable(c) ? undefined : catalogState(c).label)"
                      @click="openAssociate(c)"
                    >
                      <Link2
                        class="ds-btn__icon"
                        :size="16"
                        :stroke-width="1.5"
                        aria-hidden="true"
                      />
                      Pôr num drop
                    </button>
                    <button
                      v-if="!c.isReturned"
                      type="button"
                      class="ds-btn ds-btn--ghost ds-btn--sm"
                      :disabled="!canReturn(c)"
                      :title="returnHint(c)"
                      @click="openReturn(c)"
                    >
                      <Undo2
                        class="ds-btn__icon"
                        :size="16"
                        :stroke-width="1.5"
                        aria-hidden="true"
                      />
                      Devolver à vitrine
                    </button>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <div class="ds-table-footer">
          <span
            class="ds-hint"
            role="status"
          >
            <template v-if="hasPending">Transferências em andamento: a lista se atualiza sozinha.</template>
            <template v-else>"Pôr num drop" aloca todo o saldo livre do produto no evento.</template>
          </span>
        </div>
      </LoadState>
    </div>
  </LoadState>

  <ModalDialog
    v-if="associating"
    :title="`Pôr ${associating.product.name} num drop`"
    @close="associating = null"
  >
    <form
      id="drop-catalog-associate"
      class="ds-stack--4"
      @submit.prevent="associate.run()"
    >
      <div class="ds-field">
        <label
          class="ds-label"
          for="dca-event"
        >Drop</label>
        <select
          id="dca-event"
          v-model.number="associating.dropEventId"
          class="ds-input"
          required
        >
          <option
            value=""
            disabled
          >
            {{ eventChoices.length ? 'Selecione' : 'Nenhum drop ativo ou futuro' }}
          </option>
          <option
            v-for="e in eventChoices"
            :key="e.id"
            :value="e.id"
          >
            {{ e.name }}
          </option>
        </select>
        <span class="ds-hint">
          Sem drop ainda? <a :href="href('/admin/drops/novo')">Crie um drop</a> escolhendo este produto.
        </span>
      </div>
      <div class="ds-field">
        <label
          class="ds-label"
          for="dca-max"
        >Limite por cliente</label>
        <input
          id="dca-max"
          v-model.number="associating.maxPerCustomer"
          class="ds-input ds-numeric"
          type="number"
          min="1"
          required
          aria-describedby="dca-max-hint"
        >
        <span
          id="dca-max-hint"
          class="ds-hint"
        >Saldo alocado: {{ formatNumber(freeStockOf(associating.product)) }} un. (todo o saldo livre). O limite não muda depois.</span>
      </div>
      <p
        v-if="concentrationWarning"
        class="ds-hint"
        role="status"
      >
        {{ concentrationWarning }}
      </p>
      <p
        v-if="associate.error.value"
        class="ds-error"
        role="alert"
      >
        <AlertCircle
          :size="16"
          :stroke-width="1.5"
          aria-hidden="true"
        />
        {{ associate.error.value.message }}
      </p>
    </form>
    <template #footer>
      <button
        type="button"
        class="ds-btn ds-btn--ghost"
        @click="associating = null"
      >
        Cancelar
      </button>
      <button
        type="submit"
        form="drop-catalog-associate"
        class="ds-btn ds-btn--primary"
        :disabled="associate.isPending.value || !eventChoices.length"
        :aria-busy="associate.isPending.value"
      >
        Pôr no drop
      </button>
    </template>
  </ModalDialog>

  <ModalDialog
    v-if="returning"
    :title="`Devolver ${returning.name} à vitrine?`"
    @close="returning = null"
  >
    <div class="ds-stack--3 ds-text-sm">
      <p>
        O saldo livre ({{ formatNumber(freeStockOf(returning)) }} un.) volta para o produto na vitrine, que continua
        <strong>arquivado</strong> até alguém reativá-lo no catálogo da loja.
      </p>
      <p>A devolução leva até um minuto para concluir.</p>
      <p
        v-if="giveBack.error.value"
        class="ds-error"
        role="alert"
      >
        <AlertCircle
          :size="16"
          :stroke-width="1.5"
          aria-hidden="true"
        />
        {{ giveBack.error.value.message }}
      </p>
    </div>
    <template #footer>
      <button
        type="button"
        class="ds-btn ds-btn--ghost"
        @click="returning = null"
      >
        Cancelar
      </button>
      <button
        type="button"
        class="ds-btn ds-btn--primary"
        :disabled="giveBack.isPending.value"
        :aria-busy="giveBack.isPending.value"
        @click="giveBack.run()"
      >
        Devolver
      </button>
    </template>
  </ModalDialog>
</template>
