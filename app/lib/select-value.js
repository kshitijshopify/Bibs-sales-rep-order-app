// Polaris <s-select> cannot hold an option with an empty value ("All product types"):
// it renders <option> without a value, so the browser uses the label as the value, and
// the element then falls back to the previously selected option, so the filter could
// not be reset. Empty values travel as this marker inside the element instead.
export const EMPTY_OPTION_VALUE = "__sro_all__";
export const toOptionValue = (value) => (value === "" || value === null || value === undefined ? EMPTY_OPTION_VALUE : String(value));
export const fromOptionValue = (value) => (value === EMPTY_OPTION_VALUE ? "" : (value ?? ""));
