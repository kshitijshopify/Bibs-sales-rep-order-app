/*
 * Sales rep cart: shows the order the sales rep prepared for the customer's company
 * location and puts it in the cart with Shopify's /cart/add.js (catalog prices and
 * quantity rules apply as usual). Plain JS, no dependencies; all text via textContent.
 */
(function () {
  "use strict";

  var root = document.getElementById("sro-prepared-cart");
  if (!root || root.getAttribute("data-sro-ready")) return;
  root.setAttribute("data-sro-ready", "1");

  var texts = {};
  try {
    texts = JSON.parse(root.querySelector("[data-sro-pc-texts]").textContent);
  } catch (error) {
    texts = {};
  }
  function t(key, vars) {
    var text = texts[key] || key;
    Object.keys(vars || {}).forEach(function (name) {
      text = text.split("[" + name + "]").join(String(vars[name]));
    });
    return text;
  }

  var location = root.getAttribute("data-location");
  var proxy = root.getAttribute("data-proxy");
  var cartAdd = root.getAttribute("data-cart-add");
  var cartClear = root.getAttribute("data-cart-clear");
  var cartPage = root.getAttribute("data-cart-page");
  var cartJson = root.getAttribute("data-cart-json") || "/cart.js";
  var autoOpen = root.getAttribute("data-auto-open") === "true";
  var debug = root.getAttribute("data-debug") === "true";

  // Block setting "Show status line": one line at the bottom of the page that says what this
  // box is doing, so a missing box can be explained (the box is otherwise silent).
  var statusLine = null;
  function report(text) {
    if (!debug) return;
    if (!statusLine) {
      statusLine = el("div", "sro-pc__status");
      statusLine.setAttribute("role", "status");
      root.appendChild(statusLine);
      root.hidden = false;
    }
    statusLine.textContent = "Sales rep cart: " + text;
  }
  function warn(message, detail) {
    if (window.console && window.console.warn) window.console.warn("[sales-rep-cart] " + message, detail === undefined ? "" : detail);
  }

  if (!location) {
    report(
      "not shown. Customer: " + root.getAttribute("data-customer") + ", B2B: " + root.getAttribute("data-b2b") +
        ", company location: none. The box needs a logged-in B2B customer with a selected company location."
    );
    return;
  }
  if (!proxy) return;
  report("checking for a prepared order (location " + location + ")…");

  // "No prepared order" is remembered for 20 seconds so page changes do not ask every time.
  // Only that answer is remembered: errors are never cached, and the status line skips it.
  var NONE_KEY = "sro-pc:none:" + location;
  var NONE_MS = 20 * 1000;
  var store = {
    get: function (key) {
      try {
        return window.sessionStorage.getItem(key);
      } catch (error) {
        return null;
      }
    },
    set: function (key, value) {
      try {
        window.sessionStorage.setItem(key, value);
      } catch (error) {
        /* private mode: ask again next time */
      }
    },
  };
  var none = Number(store.get(NONE_KEY) || 0);
  if (!debug && none && Date.now() - none < NONE_MS) return;

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function postJson(url, body) {
    return fetch(url, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
    });
  }

  // Shopify's refusal of a cart request: its own text ("... sold out", "Cannot find variant") and the HTTP status.
  function readError(response) {
    return response
      .json()
      .catch(function () {
        return null;
      })
      .then(function (data) {
        var text = data && (data.description || data.message);
        return { status: response.status, text: typeof text === "string" ? text : "" };
      });
  }

  fetch(proxy + "?location=" + encodeURIComponent(location), { credentials: "same-origin", headers: { Accept: "application/json" } })
    .then(function (response) {
      return response
        .json()
        .catch(function () {
          return null;
        })
        .then(function (data) {
          return { status: response.status, data: data };
        });
    })
    .then(function (result) {
      var data = result.data;
      var cart = data && data.ok ? data.cart : null;
      if (cart && cart.lines && cart.lines.length) {
        if (store.get("sro-pc:hidden:" + cart.id)) {
          report("a prepared order is waiting, but it was hidden with × in this browser session.");
          return;
        }
        show(cart);
        report("ready: " + cart.lines.length + " product(s) waiting (location " + location + ").");
        return;
      }
      if (result.status === 200 && data && data.ok) {
        if (data.reason === "check_failed") {
          warn("the app could not check this customer with Shopify; see the app's server log");
          report("a prepared order exists, but the app could not check this customer with Shopify. See the app's server log ([prepared-cart] buyer check failed).");
          return;
        }
        store.set(NONE_KEY, String(Date.now()));
        report("no open prepared order for company location " + location + " (none sent, already used, taken back or older than the allowed days).");
        return;
      }
      var error = data && data.error;
      warn("the app answered HTTP " + result.status, error || "");
      if (result.status === 404) {
        report("the app proxy answered HTTP 404. The proxy /apps/sales-rep is not set up on this store, or the app server does not have this version yet.");
      } else if (result.status === 401 && error === "not_logged_in") {
        report("the app does not see a logged-in customer (logged_in_customer_id is empty).");
      } else if (result.status === 401) {
        report("the app is not installed for this shop, or its session is missing. Open the app once in the Shopify admin.");
      } else if (result.status === 400) {
        report("the app refused the request (HTTP 400): the app proxy signature or secret does not match.");
      } else {
        report("the app answered HTTP " + result.status + (error ? " (" + error + ")" : "") + ". See the app's server log.");
      }
    })
    .catch(function (error) {
      warn("could not show the prepared order", error);
      report("error: " + (error && error.message ? error.message : "could not reach the app") + ".");
    });

  function show(cart) {
    var units = cart.lines.reduce(function (sum, line) {
      return sum + line.quantity;
    }, 0);

    // ---- teaser in the corner ----
    var teaser = el("div", "sro-pc__teaser");
    teaser.setAttribute("role", "region");
    teaser.setAttribute("aria-label", t("teaser_title"));
    var hide = el("button", "sro-pc__hide", "×");
    hide.type = "button";
    hide.setAttribute("aria-label", t("hide"));
    hide.addEventListener("click", function () {
      store.set("sro-pc:hidden:" + cart.id, "1");
      teaser.hidden = true;
    });
    var view = el("button", "sro-pc__button", t("view"));
    view.type = "button";
    teaser.appendChild(hide);
    teaser.appendChild(el("strong", "sro-pc__teaser-title", t("teaser_title")));
    teaser.appendChild(el("p", "sro-pc__teaser-text", t("teaser_text", { count: cart.lines.length, units: units })));
    teaser.appendChild(view);

    // ---- product list ----
    var dialog = el("dialog", "sro-pc__dialog");
    dialog.setAttribute("aria-labelledby", "sro-pc-title");
    var head = el("div", "sro-pc__head");
    var title = el("h2", "sro-pc__title", t("modal_title"));
    title.id = "sro-pc-title";
    head.appendChild(title);
    var date = new Date(cart.createdAt);
    if (!isNaN(date.getTime())) {
      var dateText;
      try {
        dateText = date.toLocaleDateString(document.documentElement.lang || undefined);
      } catch (error) {
        dateText = date.toISOString().slice(0, 10); // a theme with an odd lang attribute
      }
      head.appendChild(el("p", "sro-pc__muted", t("prepared_on", { date: dateText })));
    }
    dialog.appendChild(head);

    if (cart.note) {
      var note = el("div", "sro-pc__note");
      note.appendChild(el("strong", null, t("note_label")));
      note.appendChild(el("p", null, cart.note));
      dialog.appendChild(note);
    }

    var tableWrap = el("div", "sro-pc__table-wrap");
    var table = el("table", "sro-pc__table");
    var thead = el("thead");
    var headRow = el("tr");
    [["", "sro-pc__col-image"], [t("sku"), "sro-pc__col-sku"], [t("product"), ""], [t("quantity"), "sro-pc__col-qty"]].forEach(function (col) {
      var th = el("th", col[1], col[0]);
      th.scope = "col";
      headRow.appendChild(th);
    });
    thead.appendChild(headRow);
    table.appendChild(thead);
    var tbody = el("tbody");
    cart.lines.forEach(function (line) {
      var row = el("tr");
      var imageCell = el("td", "sro-pc__col-image");
      if (line.image) {
        var image = el("img");
        image.src = /[?&]width=/.test(line.image) ? line.image : line.image + (line.image.indexOf("?") === -1 ? "?" : "&") + "width=96";
        image.alt = "";
        image.loading = "lazy";
        image.width = 48;
        image.height = 48;
        imageCell.appendChild(image);
      }
      row.appendChild(imageCell);
      row.appendChild(el("td", "sro-pc__col-sku", line.sku || "–"));
      var name = el("td");
      name.appendChild(el("span", "sro-pc__product", line.title));
      if (line.variantTitle) name.appendChild(el("span", "sro-pc__variant", line.variantTitle));
      row.appendChild(name);
      row.appendChild(el("td", "sro-pc__col-qty", String(line.quantity)));
      tbody.appendChild(row);
    });
    var totalRow = el("tr", "sro-pc__total");
    totalRow.appendChild(el("td", "sro-pc__col-image"));
    totalRow.appendChild(el("td", "sro-pc__col-sku"));
    totalRow.appendChild(el("td", "sro-pc__total-label", t("total")));
    totalRow.appendChild(el("td", "sro-pc__col-qty", String(units)));
    tbody.appendChild(totalRow);
    table.appendChild(tbody);
    tableWrap.appendChild(table);
    dialog.appendChild(tableWrap);

    var message = el("div", "sro-pc__message");
    message.setAttribute("role", "status");
    message.setAttribute("aria-live", "polite");
    dialog.appendChild(message);

    var actions = el("div", "sro-pc__actions");
    var close = el("button", "sro-pc__button sro-pc__button--secondary", t("close"));
    close.type = "button";
    var replace = el("button", "sro-pc__button", t("replace"));
    replace.type = "button";
    var add = el("button", "sro-pc__button", t("add"));
    add.type = "button";
    actions.appendChild(close);
    var right = el("div", "sro-pc__actions-right");
    right.appendChild(replace);
    right.appendChild(add);
    actions.appendChild(right);
    dialog.appendChild(actions);

    function openDialog() {
      if (typeof dialog.showModal === "function") dialog.showModal();
      else dialog.setAttribute("open", "");
      add.focus();
    }
    function closeDialog() {
      if (typeof dialog.close === "function") dialog.close();
      else dialog.removeAttribute("open");
    }
    view.addEventListener("click", openDialog);
    close.addEventListener("click", closeDialog);
    dialog.addEventListener("click", function (event) {
      if (event.target === dialog) closeDialog(); // backdrop
    });

    function busy(on) {
      [add, replace, close].forEach(function (button) {
        button.disabled = on;
      });
      if (on) {
        message.className = "sro-pc__message";
        message.textContent = t("adding");
      }
    }

    function addToCart(how) {
      if (how === "replace" && !window.confirm(t("replace_confirm"))) return;
      busy(true);
      var failed = [];
      var oldItems = null;
      var items = cart.lines.map(function (line) {
        return { id: line.id, quantity: line.quantity };
      });

      // "Clear cart and add": remember the old cart first, so it can be put back when nothing can be added.
      function readOldCart() {
        if (how !== "replace") return Promise.resolve();
        return fetch(cartJson, { credentials: "same-origin", headers: { Accept: "application/json" } })
          .then(function (response) {
            return response.ok ? response.json() : null;
          })
          .then(function (data) {
            oldItems =
              data && data.items
                ? data.items.map(function (item) {
                    var entry = { id: item.variant_id || item.id, quantity: item.quantity };
                    if (item.properties && Object.keys(item.properties).length) entry.properties = item.properties;
                    if (item.selling_plan_allocation && item.selling_plan_allocation.selling_plan) {
                      entry.selling_plan = item.selling_plan_allocation.selling_plan.id;
                    }
                    return entry;
                  })
                : null;
          })
          .catch(function () {
            oldItems = null;
          });
      }

      function showFailures(none, cartKept) {
        failed.forEach(function (item) {
          warn("could not add " + item.line.title + ": HTTP " + item.status, item.text);
        });
        report("add to cart failed: " + failed.map(function (item) { return "HTTP " + item.status + " " + item.text; }).join("; "));
        message.className = "sro-pc__message sro-pc__message--" + (none ? "error" : "warning");
        message.textContent = "";
        message.appendChild(el("p", null, t(none ? "none_added" : "some_failed")));
        var list = el("ul");
        failed.forEach(function (item) {
          var label = [item.line.title, item.line.variantTitle].filter(Boolean).join(" – ");
          list.appendChild(el("li", null, label + ": " + (item.text || "HTTP " + item.status)));
        });
        message.appendChild(list);
        if (none) {
          // Nothing was added: the buttons stay so the customer can try again.
          if (cartKept) message.appendChild(el("p", null, t("cart_kept")));
          return;
        }
        var go = el("a", "sro-pc__button", t("go_to_cart"));
        go.href = cartPage;
        message.appendChild(go);
        add.hidden = true;
        replace.hidden = true;
      }

      readOldCart()
        .then(function () {
          return how === "replace" ? postJson(cartClear, {}) : null;
        })
        .then(function () {
          return postJson(cartAdd, { items: items });
        })
        .then(function (response) {
          if (response.ok) return null;
          // One product (sold out, not in the catalog any more) must not stop the rest:
          // add them one by one and list the ones Shopify refused.
          return cart.lines.reduce(function (chain, line) {
            return chain.then(function () {
              return postJson(cartAdd, { items: [{ id: line.id, quantity: line.quantity }] }).then(function (single) {
                if (single.ok) return null;
                return readError(single).then(function (error) {
                  failed.push({ line: line, status: error.status, text: error.text });
                });
              });
            });
          }, Promise.resolve());
        })
        .then(function () {
          var added = cart.lines.length - failed.length;
          if (!added) {
            // Nothing could be added: put the old cart back (it was cleared first).
            var restore =
              how === "replace" && oldItems && oldItems.length
                ? postJson(cartAdd, { items: oldItems })
                    .then(function (response) {
                      return response.ok;
                    })
                    .catch(function () {
                      return false;
                    })
                : Promise.resolve(how === "add");
            return restore.then(function (cartKept) {
              busy(false);
              showFailures(true, cartKept);
            });
          }
          return postJson(proxy, { location: location, id: cart.id, how: how })
            .catch(function () {})
            .then(function () {
              busy(false);
              if (failed.length) {
                showFailures(false, false);
                return;
              }
              message.className = "sro-pc__message sro-pc__message--success";
              message.textContent = t("added");
              window.setTimeout(function () {
                window.location.href = cartPage;
              }, 800);
            });
        })
        .catch(function (error) {
          busy(false);
          warn("add to cart failed", error);
          report("add to cart failed: " + (error && error.message ? error.message : "no connection to the store cart") + ".");
          message.className = "sro-pc__message sro-pc__message--error";
          message.textContent = t("error");
        });
    }
    add.addEventListener("click", function () {
      addToCart("add");
    });
    replace.addEventListener("click", function () {
      addToCart("replace");
    });

    root.appendChild(teaser);
    root.appendChild(dialog);
    root.hidden = false;
    if (autoOpen && !store.get("sro-pc:opened:" + cart.id)) {
      store.set("sro-pc:opened:" + cart.id, "1");
      openDialog();
    }
  }
})();
