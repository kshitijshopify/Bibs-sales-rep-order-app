/* eslint-disable react/prop-types -- plain JS app */
// − [ 12 ] + with the catalog quantity rule (minimum / increment / maximum).
// Plain HTML so typing works with React events; styled in order.css.
import { useEffect, useState } from "react";
import { fixQuantity, normalizeRule, stepQuantity } from "../lib/quantity.js";

export function QuantityStepper({ value, rule, onChange, label, disabled = false, compact = false }) {
  const clean = normalizeRule(rule);
  const [text, setText] = useState(String(value || ""));

  useEffect(() => {
    setText(value ? String(value) : "");
  }, [value]);

  const typedQuantity = () => fixQuantity(Math.floor(Number(text) || 0), clean);
  const commit = () => {
    const fixed = typedQuantity();
    setText(fixed ? String(fixed) : "");
    if (fixed !== value) onChange(fixed);
  };
  // Typing "12" and then pressing + right away: the field's blur saves 12, but this render
  // still has the old `value`, so the step starts from what was typed.
  const step = (direction) => {
    const base = text === (value ? String(value) : "") ? value : typedQuantity();
    onChange(stepQuantity(base, clean, direction));
  };

  const atMax = clean.maximum !== null && value >= clean.maximum;

  return (
    <div className={`sro-stepper${compact ? " sro-stepper--compact" : ""}${value > 0 ? " sro-stepper--active" : ""}`}>
      <button
        type="button"
        className="sro-stepper__button"
        aria-label={`Fewer ${label}`}
        disabled={disabled || (!value && !typedQuantity())}
        onClick={() => step(-1)}
      >
        −
      </button>
      <input
        className="sro-stepper__input"
        type="number"
        inputMode="numeric"
        min={0}
        step={clean.increment}
        aria-label={`Quantity ${label}`}
        placeholder="0"
        value={text}
        disabled={disabled}
        onChange={(event) => setText(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            commit();
          }
        }}
        onFocus={(event) => event.target.select()}
      />
      <button
        type="button"
        className="sro-stepper__button"
        aria-label={`More ${label}`}
        disabled={disabled || atMax}
        onClick={() => step(1)}
      >
        +
      </button>
    </div>
  );
}
