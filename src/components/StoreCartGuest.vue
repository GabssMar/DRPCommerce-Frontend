<script setup>
import { computed, watch } from 'vue';
import { Minus, Package, Plus, ShoppingBag, Trash2 } from '@lucide/vue';
import { MAX_PER_ORDER, useBag } from '../composables/useBag';
import { useAsync } from '../composables/useAsync';
import { href } from '../router';
import { brl } from '../services/format';
import { getProductBySlug, productImage, variantLabel } from '../services/storefront-api';
import LoadState from './ui/LoadState.vue';

// Sacola de quem não entrou: a lista local de useBag ({ productId, variantId, slug, quantity }).
// Nome, foto e preço vêm da página pública do produto (products/by-slug). O total é uma
// prévia: no login os itens vão para o carrinho do servidor, que confere estoque e calcula
// o pedido. "Entrar para finalizar" abre o checkout, que pede o login e depois segue.
const emit = defineEmits(['continue-shopping']);

const { local, setLocalQuantity, removeLocal } = useBag();

const slugs = computed(() => [...new Set(local.value.map((i) => i.slug))]);
const products = useAsync(async (list) => {
  const entries = await Promise.all(list.map(async (slug) => [slug, await getProductBySlug(slug).catch(() => null)]));
  return Object.fromEntries(entries);
}, { immediate: false, initial: {} });
watch(() => slugs.value.join('|'), () => products.reload(slugs.value), { immediate: true });

// Produto que saiu da vitrine (by-slug 404) aparece como indisponível, para o cliente remover.
const rows = computed(() => local.value.map((item) => {
  const page = products.data.value[item.slug];
  const variant = page?.variants?.find((v) => v.id === item.variantId) ?? null;
  return {
    ...item,
    name: page?.product?.name ?? item.slug,
    image: productImage(page?.product),
    label: page?.product?.hasVariants ? variantLabel(variant) : '',
    unitPrice: variant?.price ?? null,
    available: Boolean(variant?.canPurchase),
    known: Boolean(page),
  };
}));

const count = computed(() => rows.value.reduce((sum, r) => sum + r.quantity, 0));
const subtotal = computed(() => rows.value.reduce((sum, r) => sum + (r.available ? r.unitPrice * r.quantity : 0), 0));
</script>

<template>
  <div class="ds-stack--8">
    <div class="ds-cluster ds-cluster--between">
      <div class="ds-stack--1">
        <p class="ds-label-caps">
          Loja
        </p>
        <h1 class="ds-title">
          Sacola
        </h1>
      </div>
      <span
        v-if="rows.length"
        class="ds-badge"
      >{{ rows.length }} {{ rows.length === 1 ? 'produto' : 'produtos' }}</span>
    </div>

    <article
      v-if="!rows.length"
      class="ds-card ds-empty"
    >
      <ShoppingBag
        :size="24"
        :stroke-width="1.5"
        aria-hidden="true"
      />
      <p>Sua sacola está vazia.</p>
      <button
        type="button"
        class="ds-btn ds-btn--secondary ds-btn--sm"
        @click="emit('continue-shopping')"
      >
        Ver vitrine
      </button>
    </article>

    <LoadState
      v-else-if="products.isLoading.value"
      class="ds-card"
      :is-loading="true"
      :lines="5"
    />

    <section
      v-else
      class="ds-grid ds-grid--sidebar"
    >
      <article
        class="ds-card ds-stack--5"
        aria-labelledby="guest-cart-items"
      >
        <h2
          id="guest-cart-items"
          class="ds-card__title"
        >
          Itens
        </h2>
        <ul
          class="ds-stack--5"
          role="list"
        >
          <li
            v-for="(row, index) in rows"
            :key="row.variantId"
            class="ds-stack--3"
          >
            <hr
              v-if="index > 0"
              class="ds-divider"
            >
            <div class="ds-cluster ds-cluster--between">
              <div class="ds-cluster">
                <img
                  v-if="row.image"
                  class="ds-card__media ds-card__media--product ds-card__media--thumb"
                  :src="row.image"
                  alt=""
                >
                <div
                  v-else
                  class="ds-card__media ds-card__media--product ds-card__media--thumb ds-card__media--placeholder"
                  aria-hidden="true"
                >
                  <Package
                    :size="16"
                    :stroke-width="1.5"
                  />
                </div>
                <div class="ds-stack--1">
                  <a
                    v-if="row.known"
                    :href="href(`/vitrine/p/${encodeURIComponent(row.slug)}`)"
                  >{{ row.name }}</a>
                  <span v-else>{{ row.name }}</span>
                  <span
                    v-if="row.label"
                    class="ds-text-xs ds-text-secondary"
                  >{{ row.label }}</span>
                  <span
                    v-if="row.available"
                    class="ds-text-sm ds-text-secondary ds-numeric"
                  >{{ brl(row.unitPrice) }} cada</span>
                  <span
                    v-else
                    class="ds-text-sm ds-text-warning"
                  >Indisponível no momento.</span>
                </div>
              </div>

              <div class="ds-cluster">
                <div
                  class="ds-cluster ds-cluster--2"
                  role="group"
                  :aria-label="`Quantidade de ${row.name}`"
                >
                  <button
                    type="button"
                    class="ds-icon-btn ds-tap"
                    :aria-label="`Diminuir quantidade de ${row.name}`"
                    :disabled="row.quantity <= 1"
                    @click="setLocalQuantity(row.variantId, row.quantity - 1)"
                  >
                    <Minus
                      :size="16"
                      :stroke-width="1.5"
                      aria-hidden="true"
                    />
                  </button>
                  <output class="ds-numeric">{{ row.quantity }}</output>
                  <button
                    type="button"
                    class="ds-icon-btn ds-tap"
                    :aria-label="`Aumentar quantidade de ${row.name}`"
                    :disabled="row.quantity >= MAX_PER_ORDER"
                    @click="setLocalQuantity(row.variantId, row.quantity + 1)"
                  >
                    <Plus
                      :size="16"
                      :stroke-width="1.5"
                      aria-hidden="true"
                    />
                  </button>
                </div>
                <span
                  v-if="row.available"
                  class="ds-numeric"
                >{{ brl(row.unitPrice * row.quantity) }}</span>
                <button
                  type="button"
                  class="ds-icon-btn ds-icon-btn--ghost ds-tap"
                  :aria-label="`Remover ${row.name} da sacola`"
                  @click="removeLocal(row.variantId)"
                >
                  <Trash2
                    :size="16"
                    :stroke-width="1.5"
                    aria-hidden="true"
                  />
                </button>
              </div>
            </div>
          </li>
        </ul>
      </article>

      <aside class="ds-card ds-stack--5">
        <h2 class="ds-card__title">
          Resumo
        </h2>
        <dl class="ds-stack--3">
          <div class="ds-cluster ds-cluster--between">
            <dt class="ds-text-secondary">
              Subtotal ({{ count }} {{ count === 1 ? 'item' : 'itens' }})
            </dt>
            <dd class="ds-numeric">
              {{ brl(subtotal) }}
            </dd>
          </div>
          <div class="ds-cluster ds-cluster--between">
            <dt class="ds-text-secondary">
              Frete e cupom
            </dt>
            <dd class="ds-text-secondary">
              no checkout
            </dd>
          </div>
        </dl>
        <p class="ds-hint">
          Entre ou crie sua conta para finalizar. Os itens vão junto, e o estoque é conferido nessa hora.
        </p>
        <a
          class="ds-btn ds-btn--primary ds-btn--lg ds-btn--block"
          :href="href('/checkout')"
        >
          Entrar para finalizar
        </a>
        <button
          type="button"
          class="ds-btn ds-btn--secondary ds-btn--block"
          @click="emit('continue-shopping')"
        >
          Continuar comprando
        </button>
      </aside>
    </section>
  </div>
</template>
