const { createHash, randomBytes, randomUUID } = require('node:crypto');
const { existsSync, readFileSync } = require('node:fs');
const { createServer } = require('node:http');
const { extname, join } = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { URL } = require('node:url');

const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = join(__dirname, 'public');
const db = new DatabaseSync(join(__dirname, 'store.db'));
const sessions = new Map();

function initDb() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      salt TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS products (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      description TEXT NOT NULL,
      price_cents INTEGER NOT NULL,
      image TEXT NOT NULL,
      category TEXT NOT NULL,
      stock INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      total_cents INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'Processing',
      customer_name TEXT NOT NULL,
      address TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id)
    );
    CREATE TABLE IF NOT EXISTS order_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL,
      product_id INTEGER NOT NULL,
      quantity INTEGER NOT NULL,
      unit_price_cents INTEGER NOT NULL,
      FOREIGN KEY (order_id) REFERENCES orders(id),
      FOREIGN KEY (product_id) REFERENCES products(id)
    );
  `);

  const totalProducts = db.prepare('SELECT COUNT(*) AS total FROM products').get().total;
  if (totalProducts > 0) return;

  const products = [
    ['Everyday Canvas Tote', 'A sturdy cotton tote with inner pockets and reinforced handles.', 2499, 'https://images.unsplash.com/photo-1590874103328-eac38a683ce7?auto=format&fit=crop&w=900&q=80', 'Bags', 24],
    ['Ceramic Pour-Over Kit', 'A compact brewer, reusable filter, and measuring scoop for slow mornings.', 4299, 'https://images.unsplash.com/photo-1495474472287-4d71bcdd2085?auto=format&fit=crop&w=900&q=80', 'Kitchen', 16],
    ['Linen Desk Journal', 'Lay-flat notebook with recycled pages and a linen cover.', 1899, 'https://images.unsplash.com/photo-1517842645767-c639042777db?auto=format&fit=crop&w=900&q=80', 'Stationery', 42],
    ['Wireless Reading Lamp', 'Warm dimmable light with USB-C charging and a clip-on base.', 3599, 'https://images.unsplash.com/photo-1507473885765-e6ed057f782c?auto=format&fit=crop&w=900&q=80', 'Home', 20],
    ['Travel Organizer Set', 'Three zip pouches for cables, toiletries, and daily carry essentials.', 2999, 'https://images.unsplash.com/photo-1553531384-cc64ac80f931?auto=format&fit=crop&w=900&q=80', 'Travel', 31],
    ['Minimal Steel Bottle', 'Insulated stainless bottle that keeps drinks cold or hot for hours.', 2799, 'https://images.unsplash.com/photo-1602143407151-7111542de6e8?auto=format&fit=crop&w=900&q=80', 'Outdoors', 28]
  ];
  const insert = db.prepare('INSERT INTO products (name, description, price_cents, image, category, stock) VALUES (?, ?, ?, ?, ?, ?)');
  for (const product of products) insert.run(...product);
}

function hashPassword(password, salt = randomBytes(16).toString('hex')) {
  const passwordHash = createHash('sha256').update(`${salt}:${password}`).digest('hex');
  return { salt, passwordHash };
}

function parseCookies(req) {
  return Object.fromEntries((req.headers.cookie || '').split(';').filter(Boolean).map((part) => {
    const [key, ...value] = part.trim().split('=');
    return [key, decodeURIComponent(value.join('='))];
  }));
}

function getSession(req, res) {
  const cookies = parseCookies(req);
  let sid = cookies.sid;
  if (!sid || !sessions.has(sid)) {
    sid = randomUUID();
    sessions.set(sid, { cart: {} });
    res.setHeader('Set-Cookie', `sid=${encodeURIComponent(sid)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=86400`);
  }
  return sessions.get(sid);
}

function sendJson(res, status, payload) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(payload));
}

function publicUser(user) {
  return user ? { id: user.id, name: user.name, email: user.email } : null;
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  if (chunks.length === 0) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString()); } catch { return {}; }
}

function cartPayload(cart) {
  const ids = Object.keys(cart).map(Number).filter(Boolean);
  if (ids.length === 0) return { items: [], totalCents: 0, count: 0 };
  const products = db.prepare(`SELECT * FROM products WHERE id IN (${ids.map(() => '?').join(',')})`).all(...ids);
  const items = products.map((product) => {
    const quantity = cart[product.id] || 0;
    return { product, quantity, lineTotalCents: quantity * product.price_cents };
  }).filter((item) => item.quantity > 0);
  return {
    items,
    totalCents: items.reduce((sum, item) => sum + item.lineTotalCents, 0),
    count: items.reduce((sum, item) => sum + item.quantity, 0)
  };
}

function serveStatic(req, res, pathname) {
  const requested = pathname === '/' ? 'index.html' : pathname.slice(1);
  const filePath = join(PUBLIC_DIR, requested);
  const fallback = join(PUBLIC_DIR, 'index.html');
  const finalPath = existsSync(filePath) ? filePath : fallback;
  const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.png': 'image/png', '.jpg': 'image/jpeg' };
  res.writeHead(200, { 'Content-Type': types[extname(finalPath)] || 'text/plain' });
  res.end(readFileSync(finalPath));
}

async function handleApi(req, res, pathname, session) {
  const method = req.method;
  const body = ['POST', 'PATCH', 'PUT'].includes(method) ? await readBody(req) : {};

  if (method === 'GET' && pathname === '/api/products') return sendJson(res, 200, { products: db.prepare('SELECT * FROM products ORDER BY id').all() });
  const productMatch = pathname.match(/^\/api\/products\/(\d+)$/);
  if (method === 'GET' && productMatch) {
    const product = db.prepare('SELECT * FROM products WHERE id = ?').get(productMatch[1]);
    return product ? sendJson(res, 200, { product }) : sendJson(res, 404, { error: 'Product not found.' });
  }
  if (method === 'GET' && pathname === '/api/session') {
    const user = session.userId ? db.prepare('SELECT id, name, email FROM users WHERE id = ?').get(session.userId) : null;
    return sendJson(res, 200, { user: publicUser(user), cart: cartPayload(session.cart || {}) });
  }
  if (method === 'POST' && pathname === '/api/register') {
    const { name, email, password } = body;
    if (!name || !email || !password || password.length < 6) return sendJson(res, 400, { error: 'Enter a name, email, and password of at least 6 characters.' });
    try {
      const normalizedEmail = email.trim().toLowerCase();
      const { salt, passwordHash } = hashPassword(password);
      const result = db.prepare('INSERT INTO users (name, email, password_hash, salt) VALUES (?, ?, ?, ?)').run(name.trim(), normalizedEmail, passwordHash, salt);
      session.userId = Number(result.lastInsertRowid);
      return sendJson(res, 201, { user: { id: session.userId, name: name.trim(), email: normalizedEmail } });
    } catch { return sendJson(res, 409, { error: 'That email is already registered.' }); }
  }
  if (method === 'POST' && pathname === '/api/login') {
    const user = db.prepare('SELECT * FROM users WHERE email = ?').get((body.email || '').trim().toLowerCase());
    const attempted = user ? hashPassword(body.password || '', user.salt).passwordHash : '';
    if (!user || attempted !== user.password_hash) return sendJson(res, 401, { error: 'Invalid email or password.' });
    session.userId = user.id;
    return sendJson(res, 200, { user: publicUser(user) });
  }
  if (method === 'POST' && pathname === '/api/logout') {
    delete session.userId;
    session.cart = {};
    return sendJson(res, 200, { ok: true });
  }
  if (method === 'GET' && pathname === '/api/cart') return sendJson(res, 200, { cart: cartPayload(session.cart || {}) });
  if (method === 'POST' && pathname === '/api/cart') {
    const product = db.prepare('SELECT id, stock FROM products WHERE id = ?').get(body.productId);
    if (!product) return sendJson(res, 404, { error: 'Product not found.' });
    session.cart = session.cart || {};
    session.cart[product.id] = Math.max(1, Math.min(product.stock, (session.cart[product.id] || 0) + Number(body.quantity || 1)));
    return sendJson(res, 200, { cart: cartPayload(session.cart) });
  }
  const cartMatch = pathname.match(/^\/api\/cart\/(\d+)$/);
  if (cartMatch && method === 'PATCH') {
    session.cart = session.cart || {};
    const quantity = Number(body.quantity);
    if (quantity <= 0) delete session.cart[cartMatch[1]];
    else session.cart[cartMatch[1]] = quantity;
    return sendJson(res, 200, { cart: cartPayload(session.cart) });
  }
  if (cartMatch && method === 'DELETE') {
    delete session.cart[cartMatch[1]];
    return sendJson(res, 200, { cart: cartPayload(session.cart || {}) });
  }
  if (pathname === '/api/orders' && !session.userId) return sendJson(res, 401, { error: 'Please log in to continue.' });
  if (method === 'POST' && pathname === '/api/orders') {
    const cart = cartPayload(session.cart || {});
    if (cart.items.length === 0) return sendJson(res, 400, { error: 'Your cart is empty.' });
    if (!body.customerName || !body.address) return sendJson(res, 400, { error: 'Enter a delivery name and address.' });
    db.exec('BEGIN');
    try {
      for (const item of cart.items) {
        const product = db.prepare('SELECT stock FROM products WHERE id = ?').get(item.product.id);
        if (!product || product.stock < item.quantity) throw new Error(`${item.product.name} is no longer available in that quantity.`);
      }
      const order = db.prepare('INSERT INTO orders (user_id, total_cents, customer_name, address) VALUES (?, ?, ?, ?)').run(session.userId, cart.totalCents, body.customerName.trim(), body.address.trim());
      for (const item of cart.items) {
        db.prepare('INSERT INTO order_items (order_id, product_id, quantity, unit_price_cents) VALUES (?, ?, ?, ?)').run(order.lastInsertRowid, item.product.id, item.quantity, item.product.price_cents);
        db.prepare('UPDATE products SET stock = stock - ? WHERE id = ?').run(item.quantity, item.product.id);
      }
      db.exec('COMMIT');
      session.cart = {};
      return sendJson(res, 201, { orderId: Number(order.lastInsertRowid), confirmation: randomUUID() });
    } catch (error) {
      db.exec('ROLLBACK');
      return sendJson(res, 400, { error: error.message });
    }
  }
  if (method === 'GET' && pathname === '/api/orders') {
    const orders = db.prepare('SELECT * FROM orders WHERE user_id = ? ORDER BY created_at DESC').all(session.userId);
    const itemsByOrder = db.prepare('SELECT oi.*, p.name, p.image FROM order_items oi JOIN products p ON p.id = oi.product_id WHERE oi.order_id = ?');
    return sendJson(res, 200, { orders: orders.map((order) => ({ ...order, items: itemsByOrder.all(order.id) })) });
  }
  return sendJson(res, 404, { error: 'API route not found.' });
}

initDb();
createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const session = getSession(req, res);
  if (url.pathname.startsWith('/api/')) return handleApi(req, res, url.pathname, session);
  return serveStatic(req, res, url.pathname);
}).listen(PORT, () => console.log(`Store running at http://localhost:${PORT}`));
