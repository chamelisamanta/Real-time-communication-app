const app = document.querySelector('#app');
const productTemplate = document.querySelector('#product-card-template');
const cartItems = document.querySelector('[data-cart-items]');
const cartTotal = document.querySelector('[data-cart-total]');
const cartCount = document.querySelector('[data-cart-count]');

const state = { products: [], user: null, cart: { items: [], totalCents: 0, count: 0 } };
const money = (cents) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(cents / 100);

async function api(path, options = {}) {
  const response = await fetch(path, { headers: { 'Content-Type': 'application/json', ...(options.headers || {}) }, ...options });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Something went wrong.');
  return data;
}

async function boot() {
  const [productsData, sessionData] = await Promise.all([api('/api/products'), api('/api/session')]);
  state.products = productsData.products;
  state.user = sessionData.user;
  state.cart = sessionData.cart;
  renderCart();
  route();
}

function setView(html) {
  app.innerHTML = html;
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function productCard(product) {
  const node = productTemplate.content.firstElementChild.cloneNode(true);
  node.querySelector('[data-link]').href = `#/product/${product.id}`;
  node.querySelector('[data-image]').src = product.image;
  node.querySelector('[data-image]').alt = product.name;
  node.querySelector('[data-category]').textContent = product.category;
  node.querySelector('[data-name]').textContent = product.name;
  node.querySelector('[data-description]').textContent = product.description;
  node.querySelector('[data-price]').textContent = money(product.price_cents);
  node.querySelector('[data-add]').addEventListener('click', async (event) => { event.preventDefault(); await addToCart(product.id); });
  return node;
}

function renderHome() {
  setView(`<section class="hero"><div><h1>Northstar Goods</h1><p>Durable daily objects for home, work, travel, and rituals worth keeping.</p></div></section><section><div class="section-title"><h2>Product Listings</h2><span>${state.products.length} products</span></div><div class="grid" data-product-grid></div></section>`);
  const grid = app.querySelector('[data-product-grid]');
  state.products.forEach((product) => grid.appendChild(productCard(product)));
}

async function renderProduct(id) {
  const { product } = await api(`/api/products/${id}`);
  setView(`<section class="detail"><img class="detail-image" src="${product.image}" alt="${product.name}"><div class="panel"><span class="eyebrow">${product.category}</span><h1>${product.name}</h1><p>${product.description}</p><p class="price">${money(product.price_cents)}</p><p>${product.stock} in stock</p><button class="primary-button" data-add>Add to cart</button></div></section>`);
  app.querySelector('[data-add]').addEventListener('click', () => addToCart(product.id));
}

function authForms(message = '') {
  setView(`<div class="section-title"><h2>Account</h2><span>Login or register to place orders</span></div><section class="auth-grid"><form class="auth-panel" data-login-form><h3>Login</h3><div class="form-grid"><label>Email <input name="email" type="email" required></label><label>Password <input name="password" type="password" required></label><button class="primary-button">Login</button></div></form><form class="auth-panel" data-register-form><h3>Register</h3><div class="form-grid"><label>Name <input name="name" required></label><label>Email <input name="email" type="email" required></label><label>Password <input name="password" type="password" minlength="6" required></label><button class="primary-button">Create account</button></div></form></section><p class="message" data-message>${message}</p>`);
  app.querySelector('[data-login-form]').addEventListener('submit', submitAuth('/api/login'));
  app.querySelector('[data-register-form]').addEventListener('submit', submitAuth('/api/register'));
}

function submitAuth(path) {
  return async (event) => {
    event.preventDefault();
    const payload = Object.fromEntries(new FormData(event.currentTarget));
    try {
      const data = await api(path, { method: 'POST', body: JSON.stringify(payload) });
      state.user = data.user;
      route('#/checkout');
    } catch (error) { app.querySelector('[data-message]').textContent = error.message; }
  };
}

function renderCheckout() {
  if (!state.user) return authForms('Create an account or log in before checkout.');
  setView(`<div class="section-title"><h2>Checkout</h2><span>${state.cart.count} items</span></div><section class="detail"><form class="panel" data-order-form><h3>Delivery</h3><div class="form-grid"><label>Name <input name="customerName" value="${state.user.name}" required></label><label>Address <textarea name="address" required></textarea></label><button class="primary-button">Place order</button></div></form><aside class="panel"><h3>Order summary</h3><div>${state.cart.items.map((item) => `<p>${item.quantity} x ${item.product.name} <strong>${money(item.lineTotalCents)}</strong></p>`).join('') || '<p>Your cart is empty.</p>'}</div><p class="price">${money(state.cart.totalCents)}</p><p class="message" data-message></p></aside></section>`);
  app.querySelector('[data-order-form]').addEventListener('submit', async (event) => {
    event.preventDefault();
    try {
      const payload = Object.fromEntries(new FormData(event.currentTarget));
      const order = await api('/api/orders', { method: 'POST', body: JSON.stringify(payload) });
      await refreshCart();
      route(`#/confirmation/${order.orderId}`);
    } catch (error) { app.querySelector('[data-message]').textContent = error.message; }
  });
}

async function renderOrders() {
  if (!state.user) return authForms('Log in to view orders.');
  const { orders } = await api('/api/orders');
  setView(`<div class="section-title"><h2>Orders</h2><span>${state.user.email}</span></div>${orders.map((order) => `<article class="order-card"><header><strong>Order #${order.id}</strong><span>${order.status} - ${money(order.total_cents)}</span></header><ul>${order.items.map((item) => `<li>${item.quantity} x ${item.name}</li>`).join('')}</ul></article>`).join('') || '<p>No orders yet.</p>'}`);
}

function renderConfirmation(id) {
  setView(`<section class="panel"><span class="eyebrow">Order placed</span><h1>Thanks for shopping with Northstar Goods.</h1><p>Your order #${id} is now processing.</p><a class="primary-button" href="#/orders">View orders</a></section>`);
}

async function addToCart(productId) {
  const { cart } = await api('/api/cart', { method: 'POST', body: JSON.stringify({ productId, quantity: 1 }) });
  state.cart = cart;
  renderCart();
  document.body.classList.add('cart-open');
}

async function refreshCart() {
  const { cart } = await api('/api/cart');
  state.cart = cart;
  renderCart();
}

function renderCart() {
  cartCount.textContent = state.cart.count || 0;
  cartTotal.textContent = money(state.cart.totalCents || 0);
  cartItems.innerHTML = state.cart.items.length ? '' : '<p>Your cart is empty.</p>';
  state.cart.items.forEach((item) => {
    const row = document.createElement('div');
    row.className = 'cart-row';
    row.innerHTML = `<img src="${item.product.image}" alt="${item.product.name}"><div><strong>${item.product.name}</strong><p>${money(item.product.price_cents)}</p></div><input type="number" min="0" max="${item.product.stock}" value="${item.quantity}" aria-label="Quantity">`;
    row.querySelector('input').addEventListener('change', async (event) => {
      const { cart } = await api(`/api/cart/${item.product.id}`, { method: 'PATCH', body: JSON.stringify({ quantity: Number(event.target.value) }) });
      state.cart = cart;
      renderCart();
    });
    cartItems.appendChild(row);
  });
}

function route(target = location.hash) {
  if (target && target !== location.hash) location.hash = target;
  const hash = location.hash || '#/';
  const [, page, id] = hash.split('/');
  if (!page) return renderHome();
  if (page === 'product') return renderProduct(id);
  if (page === 'checkout') return renderCheckout();
  if (page === 'orders') return renderOrders();
  if (page === 'confirmation') return renderConfirmation(id);
  renderHome();
}

document.querySelectorAll('[data-open-cart]').forEach((button) => button.addEventListener('click', () => document.body.classList.add('cart-open')));
document.querySelectorAll('[data-close-cart]').forEach((button) => button.addEventListener('click', () => document.body.classList.remove('cart-open')));
window.addEventListener('hashchange', () => route());
boot().catch((error) => { app.innerHTML = `<p class="message">${error.message}</p>`; });
