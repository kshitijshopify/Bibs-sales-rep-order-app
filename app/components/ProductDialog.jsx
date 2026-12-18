/* eslint-disable react/prop-types -- plain JS app */
// The product window: all variants of one product with the location's catalog price,
// quantity rule, volume prices, stock and last ordered quantity. Quantities go straight
// into the order (no separate "add to cart" step).
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ImageViewer } from "./ImageViewer.jsx";
import { QuantityStepper } from "./QuantityStepper.jsx";
import { formatMoney, shortDate } from "../lib/money.js";
import { fixQuantity, quantityProblem, ruleText, unitPriceFor } from "../lib/quantity.js";
import { lineFromVariant } from "../lib/cart.js";
import { releaseDateText } from "../lib/orderable.js";
import { normalizeText, searchTokens } from "../lib/catalog-filter.js";

function stockText(variant) {
  if (!variant.availableForSale) {
    // Out of stock and no release date: cannot be ordered. With a release date it can (pre-order).
    if (variant.orderable === false) return { text: "Out of stock", note: "Cannot be ordered", tone: "critical" };
    if (variant.releaseDate) return { text: "Out of stock", note: `Release ${releaseDateText(variant.releaseDate)}`, tone: "warning" };
    return { text: "Out of stock", tone: "critical" };
  }
  if (variant.tracked === false) return { text: "Available", tone: "neutral" };
  if (variant.inventoryQuantity === null) return { text: "In stock", tone: "neutral" };
  if (variant.inventoryQuantity <= 0) return { text: variant.continueSelling ? "Backorder" : "Out of stock", tone: "warning" };
  return { text: `${variant.inventoryQuantity} in stock`, tone: "neutral" };
}

function VariantRow({ product, variant, quantity, lastOrdered, onQuantity, onZoom }) {
  const stock = stockText(variant);
  const blocked = variant.orderable === false;
  const rule = ruleText(variant.rule);
  const problem = quantityProblem(quantity, variant.rule);
  const unit = unitPriceFor(variant.price, variant.priceBreaks, quantity || variant.rule.minimum);
  const label = product.singleVariant ? product.title : `${product.title} – ${variant.title}`;
  return (
    <div className={`sro-variant${quantity ? " sro-variant--active" : ""}${blocked ? " sro-variant--blocked" : ""}`}>
      {variant.image ? (
        <button
          type="button"
          className="sro-variant__thumb sro-zoomable"
          aria-label={`Enlarge image of ${label}`}
          onClick={() => onZoom({ src: variant.imageLarge ?? variant.image, fallback: variant.image, alt: label })}
        >
          <img src={variant.image} alt="" loading="lazy" />
        </button>
      ) : (
        <span className="sro-variant__thumb" />
      )}
      <span className="sro-variant__name">
        <span className="sro-variant__title">{product.singleVariant ? "Default" : variant.title}</span>
        <span className="sro-variant__sub">
          {variant.sku ? `SKU ${variant.sku}` : null}
          {variant.sku && rule ? " · " : null}
          {rule || null}
        </span>
        {problem ? <span className="sro-variant__problem">{problem}</span> : null}
      </span>
      <span className={`sro-variant__stock sro-tone-${stock.tone}`}>
        {stock.text}
        {stock.note ? <span className="sro-variant__stock-note">{stock.note}</span> : null}
      </span>
      <span className="sro-variant__price">
        <span>{formatMoney(unit, variant.currency)}</span>
        {variant.converted ? (
          <span className="sro-variant__breaks">{formatMoney(variant.catalogPrice, variant.catalogCurrency)} in catalog</span>
        ) : null}
        {variant.compareAtPrice && variant.compareAtPrice > (variant.price ?? 0) ? (
          <s className="sro-muted">{formatMoney(variant.compareAtPrice, variant.currency)}</s>
        ) : null}
        {variant.priceBreaks.length ? (
          <span className="sro-variant__breaks">
            {variant.priceBreaks.map((b) => `${b.minimumQuantity}+ ${formatMoney(b.price, variant.currency)}`).join(" · ")}
          </span>
        ) : null}
      </span>
      <span className="sro-variant__last">
        {lastOrdered ? (
          <>
            <span>Last: {lastOrdered.lastQuantity}</span>
            <span className="sro-muted">{shortDate(lastOrdered.lastOrderedAt)}</span>
          </>
        ) : (
          <span className="sro-muted">—</span>
        )}
      </span>
      <span className="sro-variant__qty">
        <QuantityStepper
          value={quantity}
          rule={variant.rule}
          label={label}
          decreaseOnly={blocked}
          onChange={(qty) => onQuantity(lineFromVariant(product, variant), qty)}
        />
      </span>
    </div>
  );
}

export function ProductDialog({ card, labels = [], detail, history, cartLines, onQuantity, onClose, onRetry }) {
  const dialogRef = useRef(null);
  const [filter, setFilter] = useState("");
  // The image shown full size, if any: Escape closes it first, then the window.
  const [zoom, setZoom] = useState(null);
  const zoomRef = useRef(null);
  zoomRef.current = zoom;
  const closeZoom = useCallback(() => setZoom(null), []);

  useEffect(() => {
    const onKey = (event) => {
      if (event.key !== "Escape") return;
      if (zoomRef.current) setZoom(null);
      else onClose();
    };
    window.addEventListener("keydown", onKey);
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    dialogRef.current?.focus();
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = previous;
    };
  }, [onClose]);

  const product = detail?.data ?? null;
  const variants = useMemo(() => {
    if (!product) return [];
    const tokens = searchTokens(filter);
    if (!tokens.length) return product.variants;
    return product.variants.filter((variant) => {
      const text = normalizeText([variant.title, variant.sku, ...variant.options.map((o) => o.value)].join(" "));
      return tokens.every((token) => text.includes(token));
    });
  }, [product, filter]);

  const quantities = useMemo(() => {
    const map = {};
    for (const line of Object.values(cartLines)) map[line.variantId] = line.quantity;
    return map;
  }, [cartLines]);

  const inOrder = product ? product.variants.filter((variant) => quantities[variant.id]) : [];
  const units = inOrder.reduce((sum, variant) => sum + quantities[variant.id], 0);
  const total = inOrder.reduce((sum, variant) => sum + (unitPriceFor(variant.price, variant.priceBreaks, quantities[variant.id]) ?? 0) * quantities[variant.id], 0);
  const repeatable = product
    ? product.variants.filter((variant) => history?.variants?.[variant.id]?.lastQuantity > 0 && !quantities[variant.id] && variant.orderable !== false)
    : [];
  const blockedCount = product ? product.variants.filter((variant) => variant.orderable === false).length : 0;

  const fillLastQuantities = () => {
    for (const variant of repeatable) {
      onQuantity(lineFromVariant(product, variant), fixQuantity(history.variants[variant.id].lastQuantity, variant.rule));
    }
  };

  const title = product?.title ?? card?.title ?? "Product";
  const image = product?.image ?? card?.image;
  // The first priced variant: a variant without a price has no currency.
  const currency = product?.variants?.find((variant) => variant.currency)?.currency ?? card?.currency;

  return (
    // The backdrop closes the window on click; Escape does the same from the keyboard.
    // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions
    <div className="sro-overlay" onClick={(event) => event.target === event.currentTarget && onClose()}>
      <div className="sro-dialog" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} ref={dialogRef}>
        <div className="sro-dialog__header">
          {image ? (
            <button
              type="button"
              className="sro-dialog__image sro-zoomable"
              aria-label="Enlarge image"
              title="Enlarge image"
              onClick={() => setZoom({ src: product?.imageLarge ?? image, fallback: image, alt: product?.imageAlt ?? card?.imageAlt ?? title })}
            >
              <img src={image} alt="" />
            </button>
          ) : (
            <span className="sro-dialog__image" />
          )}
          <div className="sro-dialog__heading">
            <h2>{title}</h2>
            {labels.length ? (
              <span className="sro-dialog__tags">
                {labels.map((label) => (
                  <span key={label.id} className="sro-label">
                    {label.text}
                  </span>
                ))}
              </span>
            ) : null}
            <span className="sro-muted">
              {[card?.productType, card?.vendor].filter(Boolean).join(" · ")}
              {product && !product.singleVariant ? ` · ${product.variants.length} variants` : ""}
            </span>
            {card?.tags?.length ? (
              <span className="sro-dialog__tags">
                {card.tags.slice(0, 8).map((tag) => (
                  <span key={tag} className="sro-tag">
                    {tag}
                  </span>
                ))}
              </span>
            ) : null}
          </div>
          <button type="button" className="sro-icon-button" aria-label="Close" onClick={onClose}>
            ×
          </button>
        </div>

        <div className="sro-dialog__body">
          {!detail || detail.status === "loading" ? (
            <div className="sro-center">
              <s-spinner accessibilityLabel="Loading variants" />
            </div>
          ) : null}
          {detail?.status === "error" ? (
            <s-banner tone="critical" heading="Could not load this product">
              <s-paragraph>{detail.error?.message}</s-paragraph>
              <s-button onClick={onRetry}>Try again</s-button>
            </s-banner>
          ) : null}
          {product ? (
            <>
              {product.conversionError ? (
                <s-banner tone="warning">
                  <s-paragraph>{product.conversionError}</s-paragraph>
                </s-banner>
              ) : null}
              {product.variants.length === 0 ? (
                <s-banner tone="warning">
                  <s-paragraph>This product is not available for this customer.</s-paragraph>
                </s-banner>
              ) : null}
              {blockedCount ? (
                <s-banner tone="warning">
                  <s-paragraph>
                    {blockedCount === 1 ? "1 variant is" : `${blockedCount} variants are`} out of stock and {blockedCount === 1 ? "has" : "have"} no release date, so{" "}
                    {blockedCount === 1 ? "it" : "they"} cannot be ordered.
                  </s-paragraph>
                </s-banner>
              ) : null}
              {product.variants.length > 10 || repeatable.length ? (
                <div className="sro-dialog__tools">
                  {product.variants.length > 10 ? (
                    <input
                      className="sro-input"
                      type="search"
                      placeholder="Filter variants (colour, size, SKU)"
                      aria-label="Filter variants"
                      value={filter}
                      onChange={(event) => setFilter(event.target.value)}
                    />
                  ) : (
                    <span />
                  )}
                  {repeatable.length ? (
                    <s-button onClick={fillLastQuantities}>Use last ordered quantities ({repeatable.length})</s-button>
                  ) : null}
                </div>
              ) : null}
              <div className="sro-variants">
                <div className="sro-variant sro-variant--head" aria-hidden="true">
                  <span />
                  <span>Variant</span>
                  <span>Stock</span>
                  <span>Price</span>
                  <span>Last order</span>
                  <span>Quantity</span>
                </div>
                {variants.map((variant) => (
                  <VariantRow
                    key={variant.id}
                    product={product}
                    variant={variant}
                    quantity={quantities[variant.id] ?? 0}
                    lastOrdered={history?.variants?.[variant.id]}
                    onQuantity={onQuantity}
                    onZoom={setZoom}
                  />
                ))}
                {!variants.length && product.variants.length ? <p className="sro-muted sro-pad">No variant matches “{filter}”.</p> : null}
              </div>
            </>
          ) : null}
        </div>

        <div className="sro-dialog__footer">
          <span>
            {units ? (
              <>
                <strong>{units}</strong> {units === 1 ? "unit" : "units"} of this product in the order · {formatMoney(total, currency)}
              </>
            ) : (
              <span className="sro-muted">Set a quantity to add a variant to the order.</span>
            )}
          </span>
          <s-button variant="primary" onClick={onClose}>
            Done
          </s-button>
        </div>
      </div>
      {zoom ? <ImageViewer src={zoom.src} fallback={zoom.fallback} alt={zoom.alt} onClose={closeZoom} /> : null}
    </div>
  );
}
