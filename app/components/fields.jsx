// Polaris form fields wired up for React 18 (same approach as the other BIBS apps).
/* eslint-disable react/prop-types -- plain JS app; props are documented above each component. */
//
// Polaris web components emit native DOM events that React 18 does not bind through
// JSX props (only clicks work), so inputs are wired up with refs. Boolean attributes
// are only spread when true: React 18 would otherwise write "false" as a (truthy)
// attribute value.
import { useEffect, useRef } from "react";

export function useElementEvent(ref, eventName, handler) {
  const saved = useRef(handler);
  saved.current = handler;
  useEffect(() => {
    const element = ref.current;
    if (!element) return undefined;
    const listener = (event) => saved.current(event);
    element.addEventListener(eventName, listener);
    return () => element.removeEventListener(eventName, listener);
  }, [ref, eventName]);
}

export const flag = (name, on) => (on ? { [name]: true } : {});

/** Polaris search field, debounced. `initialValue` is only used on mount (remount with `key` to reset). */
export function SearchField({ label, placeholder, onChange, delay = 150, initialValue = "", hideLabel = true }) {
  const ref = useRef(null);
  const timer = useRef(null);
  useElementEvent(ref, "input", (event) => {
    const value = event.currentTarget?.value ?? event.target?.value ?? "";
    clearTimeout(timer.current);
    timer.current = setTimeout(() => onChange(value), delay);
  });
  useEffect(() => {
    if (ref.current && initialValue) ref.current.value = initialValue;
    return () => clearTimeout(timer.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only on mount
  }, []);
  return (
    <s-search-field
      ref={ref}
      label={label}
      placeholder={placeholder}
      {...(hideLabel ? { labelAccessibilityVisibility: "exclusive" } : {})}
    />
  );
}

/** Polaris select. options: [{ value, label }] */
export function SelectField({ label, value, options, onChange, hideLabel = false, details }) {
  const ref = useRef(null);
  useElementEvent(ref, "change", (event) => onChange(event.currentTarget?.value ?? event.target?.value ?? ""));
  useEffect(() => {
    if (ref.current && ref.current.value !== value) ref.current.value = value;
  }, [value]);
  return (
    <s-select
      ref={ref}
      label={label}
      value={value}
      {...(details ? { details } : {})}
      {...(hideLabel ? { labelAccessibilityVisibility: "exclusive" } : {})}
    >
      {options.map((o) => (
        <s-option key={o.value} value={o.value} {...flag("selected", o.value === value)}>
          {o.label}
        </s-option>
      ))}
    </s-select>
  );
}

/** Polaris text field (controlled through a ref). */
export function TextField({ label, value, onChange, placeholder, details, maxLength }) {
  const ref = useRef(null);
  useElementEvent(ref, "input", (event) => onChange(event.currentTarget?.value ?? event.target?.value ?? ""));
  useEffect(() => {
    if (ref.current && ref.current.value !== value) ref.current.value = value;
  }, [value]);
  return (
    <s-text-field
      ref={ref}
      label={label}
      placeholder={placeholder}
      {...(details ? { details } : {})}
      {...(maxLength ? { maxLength } : {})}
    />
  );
}

/** Polaris multi-line text field (controlled through a ref). */
export function TextAreaField({ label, value, onChange, placeholder, rows = 3, maxLength }) {
  const ref = useRef(null);
  useElementEvent(ref, "input", (event) => onChange(event.currentTarget?.value ?? event.target?.value ?? ""));
  useEffect(() => {
    if (ref.current && ref.current.value !== value) ref.current.value = value;
  }, [value]);
  return <s-text-area ref={ref} label={label} placeholder={placeholder} rows={rows} {...(maxLength ? { maxLength } : {})} />;
}
