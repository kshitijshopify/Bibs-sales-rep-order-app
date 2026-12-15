/* eslint-disable react/prop-types -- plain JS app */
// The order being built: contact, lines, PO number, note, Shopify's price check and
// "Save as draft order".
import { useState } from "react";
import { QuantityStepper } from "./QuantityStepper.jsx";
import { SelectField, TextAreaField, TextField, flag } from "./fields.jsx";
import { formatMoney } from "../lib/money.js";
import { quantityProblem, unitPriceFor } from "../lib/quantity.js";
import { lineTotal, linesByProduct } from "../lib/cart.js";

function CalculationBox({ calculation, differences, cartCurrency }) {
  const currency = calculation.currency;
  const converted = Boolean(cartCurrency && currency && cartCurrency !== currency);
  const rows = [
    ["Subtotal", calculation.subtotal],
    calculation.discounts ? ["Discounts", -calculation.discounts] : null,
    ["Shipping", calculation.shipping],
    [calculation.taxesIncluded ? "Tax (included)" : "Tax", calculation.tax],
  ].filter(Boolean);
  return (
    <div className="sro-calc">
      <div className="sro-calc__title">Shopify&apos;s calculation{currency ? ` (${currency})` : ""}</div>
      {converted ? (
        <div className="sro-muted sro-small">
          Shopify converted the {cartCurrency} catalog prices to {currency}. These are the amounts on the draft order.
        </div>
      ) : null}
      {rows.map(([label, amount]) => (
        <div key={label} className="sro-calc__row">
          <span>{label}</span>
          <span>{formatMoney(amount, currency)}</span>
        </div>
      ))}
      <div className="sro-calc__row sro-calc__row--total">
        <span>Total</span>
        <span>{formatMoney(calculation.total, currency)}</span>
      </div>
      {differences.length ? (
        <s-banner tone="warning" heading="Some prices differ from the catalog price shown">
          <s-unordered-list>
            {differences.map((d) => (
              <s-list-item key={d.variantId}>
                {d.title}: app {formatMoney(d.expected, currency)}, Shopify {formatMoney(d.actual, currency)}
              </s-list-item>
            ))}
          </s-unordered-list>
        </s-banner>
      ) : null}
      {calculation.warnings.length ? (
        <s-banner tone="warning">
          {calculation.warnings.map((warning) => (
            <s-paragraph key={warning}>{warning}</s-paragraph>
          ))}
        </s-banner>
      ) : null}
    </div>
  );
}

export function OrderPanel({
  location,
  cart,
  summary,
  unavailableProductIds,
  onQuantity,
  onContact,
  onNote,
  onPoNumber,
  onClear,
  onCalculate,
  onSave,
  calculating,
  saving,
  calculation,
  differences,
  error,
  created,
  onDismissCreated,
  lastOrder,
  onAddLastOrder,
  addingLastOrder,
}) {
  const [confirmClear, setConfirmClear] = useState(false);
  const groups = linesByProduct(cart);
  const currency = summary.currency ?? location.currency;
  const contactOptions = location.contacts.map((contact) => ({
    value: contact.id,
    label: `${contact.name}${contact.email ? ` (${contact.email})` : ""}${contact.isMainContact ? " · main contact" : ""}`,
  }));
  const blockers = [];
  if (!summary.lineCount) blockers.push("Add products first.");
  if (!cart.contactId) blockers.push("Choose who the order is for.");
  if (summary.problems) blockers.push(`${summary.problems} line(s) break the quantity rules.`);
  const unavailableGroups = groups.filter((group) => group.productId && unavailableProductIds?.has(group.productId));
  if (unavailableGroups.length) {
    blockers.push(`${unavailableGroups.length} product(s) are not in this customer's catalog any more. Remove them first.`);
  }

  return (
    <div className="sro-panel">
      <div className="sro-panel__head">
        <h2>Order</h2>
        <span className="sro-muted">
          {summary.lineCount ? `${summary.units} units · ${summary.lineCount} ${summary.lineCount === 1 ? "line" : "lines"}` : "Empty"}
        </span>
      </div>

      {created ? (
        <s-banner tone="success" heading={`Draft order ${created.name} saved`}>
          <s-paragraph>
            {created.total !== null ? `Total ${formatMoney(created.total, created.currency)}. ` : ""}It is in Shopify Admin → Orders →
            Drafts.
          </s-paragraph>
          {created.warning ? <s-paragraph>{created.warning}</s-paragraph> : null}
          <s-stack direction="inline" gap="small-200">
            <s-button href={`shopify://admin/draft_orders/${created.legacyId}`} target="_top">
              Open draft order
            </s-button>
            <s-button variant="tertiary" onClick={onDismissCreated}>
              Close
            </s-button>
          </s-stack>
        </s-banner>
      ) : null}

      {location.contacts.length ? (
        <SelectField
          label="Order for (contact)"
          value={cart.contactId ?? ""}
          options={cart.contactId ? contactOptions : [{ value: "", label: "Choose a contact" }, ...contactOptions]}
          onChange={(value) => onContact(value || null)}
        />
      ) : (
        <s-banner tone="critical">
          <s-paragraph>This location has no contacts. Add a contact to the company in Shopify before creating an order.</s-paragraph>
        </s-banner>
      )}

      {lastOrder && lastOrder.lines.length ? (
        <s-button onClick={onAddLastOrder} {...flag("loading", addingLastOrder)} {...flag("disabled", addingLastOrder)}>
          Add last order ({lastOrder.name}, {lastOrder.lines.length} lines)
        </s-button>
      ) : null}

      <div className="sro-panel__lines">
        {!groups.length ? <p className="sro-muted">Open a product and set quantities to build the order.</p> : null}
        {groups.map((group) => (
          <div key={group.productId ?? group.lines[0].variantId} className="sro-line-group">
            <div className="sro-line-group__head">
              <span className="sro-line-group__thumb">{group.image ? <img src={group.image} alt="" loading="lazy" /> : null}</span>
              <span className="sro-line-group__title">{group.productTitle}</span>
            </div>
            {unavailableProductIds?.has(group.productId) ? (
              <div className="sro-line-group__warning">
                <span className="sro-variant__problem">Not in this customer&apos;s catalog any more.</span>
                <s-button
                  variant="tertiary"
                  tone="critical"
                  onClick={() => group.lines.forEach((line) => onQuantity(line, 0))}
                >
                  Remove
                </s-button>
              </div>
            ) : null}
            {group.lines.map((line) => {
              const problem = quantityProblem(line.quantity, line.rule);
              const total = lineTotal(line);
              const label = [line.productTitle, line.variantTitle].filter(Boolean).join(" – ");
              return (
                <div key={line.variantId} className="sro-line">
                  <span className="sro-line__name">
                    <span>{line.variantTitle ?? "Default"}</span>
                    <span className="sro-muted">
                      {formatMoney(unitPriceFor(line.price, line.priceBreaks, line.quantity), line.currency)} each
                    </span>
                    {problem ? <span className="sro-variant__problem">{problem}</span> : null}
                  </span>
                  <QuantityStepper compact value={line.quantity} rule={line.rule} label={label} onChange={(qty) => onQuantity(line, qty)} />
                  <span className="sro-line__total">{total === null ? "—" : formatMoney(total, line.currency)}</span>
                </div>
              );
            })}
          </div>
        ))}
      </div>

      {groups.length ? (
        <div className="sro-panel__subtotal">
          <span>Estimated subtotal</span>
          <strong>{summary.mixedCurrencies ? "Mixed currencies" : formatMoney(summary.subtotal, currency)}</strong>
        </div>
      ) : null}
      {summary.mixedCurrencies ? (
        <p className="sro-muted sro-small">
          Some lines were added with prices in another currency. “Check prices” shows Shopify&apos;s total in {location.currency}.
        </p>
      ) : null}

      <TextField label="PO number (optional)" value={cart.poNumber} onChange={onPoNumber} maxLength={255} />
      <TextAreaField label="Note (optional)" value={cart.note} onChange={onNote} rows={2} maxLength={5000} />

      {calculation ? <CalculationBox calculation={calculation} differences={differences} cartCurrency={summary.currency} /> : null}
      {error ? (
        <s-banner tone="critical">
          <s-paragraph>{error.message}</s-paragraph>
        </s-banner>
      ) : null}

      {blockers.length && groups.length ? <p className="sro-muted">{blockers.join(" ")}</p> : null}

      <div className="sro-panel__actions">
        <s-button
          onClick={onCalculate}
          {...flag("loading", calculating)}
          {...flag("disabled", Boolean(blockers.length) || calculating || saving)}
        >
          Check prices
        </s-button>
        <s-button
          variant="primary"
          onClick={onSave}
          {...flag("loading", saving)}
          {...flag("disabled", Boolean(blockers.length) || calculating || saving)}
        >
          Save as draft order
        </s-button>
      </div>

      {groups.length ? (
        <div className="sro-panel__clear">
          {confirmClear ? (
            <>
              <span className="sro-muted">Remove all lines?</span>
              <s-button
                variant="tertiary"
                tone="critical"
                onClick={() => {
                  setConfirmClear(false);
                  onClear();
                }}
              >
                Yes, clear order
              </s-button>
              <s-button variant="tertiary" onClick={() => setConfirmClear(false)}>
                Keep
              </s-button>
            </>
          ) : (
            <s-button variant="tertiary" onClick={() => setConfirmClear(true)}>
              Clear order
            </s-button>
          )}
        </div>
      ) : null}
    </div>
  );
}
