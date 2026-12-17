/* eslint-disable react/prop-types -- plain JS app */
// A product tile in the grid, like on the storefront: image, title, catalog price.
// Variants are only shown after a click (ProductDialog).
import { formatPriceRange, shortDate } from "../lib/money.js";

export function ProductCard({ product, stats, units, labels = [], onOpen }) {
  const variantText = product.singleVariant ? "1 variant" : `${product.variantsCount} variants`;
  return (
    <button type="button" className={`sro-card${units ? " sro-card--in-order" : ""}`} onClick={() => onOpen(product.id)}>
      <span className="sro-card__media">
        {product.image ? (
          <img src={product.image} alt={product.imageAlt} loading="lazy" decoding="async" />
        ) : (
          <span className="sro-card__placeholder">No image</span>
        )}
        {labels.length ? (
          <span className="sro-card__labels">
            {labels.map((label) => (
              <span key={label.id} className="sro-label">
                {label.text}
              </span>
            ))}
          </span>
        ) : null}
        {units ? <span className={`sro-card__in-order${labels.length ? " sro-card__in-order--low" : ""}`}>{units} in order</span> : null}
      </span>
      <span className="sro-card__body">
        <span className="sro-card__title">{product.title}</span>
        <span className="sro-card__price" title={product.approximate ? `Approximate, converted from ${product.catalogCurrency}` : undefined}>
          {product.approximate && product.minPrice !== null ? "≈ " : ""}
          {formatPriceRange(product.minPrice, product.maxPrice, product.currency)}
        </span>
        <span className="sro-card__meta">
          {variantText}
          {product.productType ? ` · ${product.productType}` : ""}
        </span>
        {stats ? (
          <span className="sro-card__ordered">
            Ordered {stats.orders}× · last {shortDate(stats.lastOrderedAt)}
          </span>
        ) : null}
      </span>
    </button>
  );
}
