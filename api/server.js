import express from 'express';
import compression from 'compression';
import cors from 'cors';
import { PrismaClient } from '@prisma/client';
import pg from 'pg';
import { PrismaPg } from '@prisma/adapter-pg';
import OpenAI from 'openai';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const PORT = process.env.PORT || 3032;

// ── DB ─────────────────────────────────────────────────────────────────────
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const adapter = new PrismaPg(pool);
const prisma = new PrismaClient({ adapter });

// ── OpenAI ─────────────────────────────────────────────────────────────────
const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

// ── App ────────────────────────────────────────────────────────────────────
const app = express();
app.use(compression());
app.use(cors());
app.use(express.json());
app.use(express.static(join(ROOT, 'public')));

// ══════════════════════════════════════════════════════════════════════════
// AGENT TOOLS — funciones que el agente puede ejecutar
// ══════════════════════════════════════════════════════════════════════════
const TOOLS = [
  {
    type: 'function',
    function: {
      name: 'buscar_libros',
      description: 'Busca libros por título, autor, género o ISBN. Devuelve lista con stock actual.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Texto a buscar en título o autor' },
          genero: { type: 'string', description: 'Filtrar por género' },
          stock_bajo: { type: 'boolean', description: 'Solo libros con stock bajo (bajo mínimo)' },
          sin_stock: { type: 'boolean', description: 'Solo libros con stock = 0' },
          limite: { type: 'number', description: 'Máximo de resultados (default: 10)' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'agregar_libro',
      description: 'Crea un libro nuevo en el sistema.',
      parameters: {
        type: 'object',
        required: ['titulo', 'autor'],
        properties: {
          titulo: { type: 'string' },
          autor: { type: 'string' },
          isbn: { type: 'string' },
          genero: { type: 'string' },
          editorial: { type: 'string' },
          anio: { type: 'number' },
          precio: { type: 'number' },
          stock_inicial: { type: 'number', description: 'Stock inicial (default: 0)' },
          stock_minimo: { type: 'number', description: 'Alerta cuando baja de este número (default: 5)' },
          ubicacion: { type: 'string', description: 'Dónde está físicamente, ej: Estante A-3' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'registrar_entrada',
      description: 'Registra la llegada de stock (compra, devolución, etc.)',
      parameters: {
        type: 'object',
        required: ['libro_id', 'cantidad'],
        properties: {
          libro_id: { type: 'string', description: 'ID del libro' },
          cantidad: { type: 'number', description: 'Cuántos ejemplares entran (positivo)' },
          motivo: { type: 'string', description: 'Motivo: compra, devolución, ajuste, etc.' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'registrar_salida',
      description: 'Registra la salida de stock (venta, préstamo, pérdida, etc.)',
      parameters: {
        type: 'object',
        required: ['libro_id', 'cantidad'],
        properties: {
          libro_id: { type: 'string', description: 'ID del libro' },
          cantidad: { type: 'number', description: 'Cuántos ejemplares salen (positivo)' },
          motivo: { type: 'string', description: 'Motivo: venta, préstamo, donación, etc.' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'ajustar_stock',
      description: 'Establece el stock exacto de un libro (inventario físico).',
      parameters: {
        type: 'object',
        required: ['libro_id', 'stock_nuevo'],
        properties: {
          libro_id: { type: 'string' },
          stock_nuevo: { type: 'number', description: 'Cantidad real contada en inventario' },
          motivo: { type: 'string', description: 'Motivo del ajuste' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'ver_movimientos',
      description: 'Historial de entradas y salidas de un libro o de todos.',
      parameters: {
        type: 'object',
        properties: {
          libro_id: { type: 'string', description: 'ID del libro (omitir para todos)' },
          dias: { type: 'number', description: 'Últimos N días (default: 30)' },
          tipo: { type: 'string', enum: ['entrada', 'salida', 'ajuste'], description: 'Filtrar por tipo' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'estadisticas',
      description: 'Resumen general: total de libros, stock total, libros sin stock, top ventas.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'editar_libro',
      description: 'Modifica datos de un libro (precio, ubicación, stock mínimo, etc.).',
      parameters: {
        type: 'object',
        required: ['libro_id'],
        properties: {
          libro_id: { type: 'string' },
          titulo: { type: 'string' },
          autor: { type: 'string' },
          precio: { type: 'number' },
          stock_minimo: { type: 'number' },
          ubicacion: { type: 'string' },
          genero: { type: 'string' },
        },
      },
    },
  },
];

// ══════════════════════════════════════════════════════════════════════════
// TOOL EXECUTION — cada función hace algo real en la DB
// ══════════════════════════════════════════════════════════════════════════
async function executeTool(name, args) {
  switch (name) {

    case 'buscar_libros': {
      const where = {};
      if (args.query) {
        where.OR = [
          { title: { contains: args.query, mode: 'insensitive' } },
          { author: { contains: args.query, mode: 'insensitive' } },
          { isbn: { contains: args.query, mode: 'insensitive' } },
        ];
      }
      if (args.genero) where.genre = { contains: args.genero, mode: 'insensitive' };
      if (args.stock_bajo) where.stock = { lt: prisma.raw ? undefined : -1 }; // handled below
      if (args.sin_stock) where.stock = 0;

      let books = await prisma.book.findMany({
        where,
        orderBy: { title: 'asc' },
        take: args.limite || 15,
      });

      if (args.stock_bajo) {
        books = books.filter(b => b.stock < b.minStock);
      }

      return books.map(b => ({
        id: b.id,
        titulo: b.title,
        autor: b.author,
        genero: b.genre,
        editorial: b.publisher,
        isbn: b.isbn,
        stock: b.stock,
        stock_minimo: b.minStock,
        precio: b.price,
        ubicacion: b.location,
        alerta_stock: b.stock < b.minStock,
        sin_stock: b.stock === 0,
      }));
    }

    case 'agregar_libro': {
      // Buscar portada por ISBN en Open Library
      let coverUrl = null;
      if (args.isbn) {
        coverUrl = `https://covers.openlibrary.org/b/isbn/${args.isbn}-M.jpg`;
      }
      const book = await prisma.book.create({
        data: {
          title: args.titulo,
          author: args.autor,
          isbn: args.isbn || null,
          genre: args.genero || null,
          publisher: args.editorial || null,
          year: args.anio || null,
          price: args.precio || null,
          coverUrl,
          stock: args.stock_inicial || 0,
          minStock: args.stock_minimo || 5,
          location: args.ubicacion || null,
        },
      });
      if (args.stock_inicial > 0) {
        await prisma.stockMovement.create({
          data: { bookId: book.id, type: 'entrada', quantity: args.stock_inicial, reason: 'Stock inicial' },
        });
      }
      return { ok: true, id: book.id, titulo: book.title, autor: book.author, stock: book.stock };
    }

    case 'registrar_entrada': {
      const book = await prisma.book.update({
        where: { id: args.libro_id },
        data: { stock: { increment: args.cantidad } },
      });
      await prisma.stockMovement.create({
        data: { bookId: args.libro_id, type: 'entrada', quantity: args.cantidad, reason: args.motivo || 'Entrada de stock' },
      });
      return { ok: true, titulo: book.title, stock_anterior: book.stock - args.cantidad, stock_nuevo: book.stock, cantidad_ingresada: args.cantidad };
    }

    case 'registrar_salida': {
      const current = await prisma.book.findUnique({ where: { id: args.libro_id } });
      if (!current) return { error: 'Libro no encontrado' };
      if (current.stock < args.cantidad) return { error: `Stock insuficiente. Stock actual: ${current.stock}, querés sacar: ${args.cantidad}` };
      const book = await prisma.book.update({
        where: { id: args.libro_id },
        data: { stock: { decrement: args.cantidad } },
      });
      await prisma.stockMovement.create({
        data: { bookId: args.libro_id, type: 'salida', quantity: -args.cantidad, reason: args.motivo || 'Salida de stock' },
      });
      return { ok: true, titulo: book.title, stock_anterior: book.stock + args.cantidad, stock_nuevo: book.stock, cantidad_salida: args.cantidad };
    }

    case 'ajustar_stock': {
      const current = await prisma.book.findUnique({ where: { id: args.libro_id } });
      if (!current) return { error: 'Libro no encontrado' };
      const diff = args.stock_nuevo - current.stock;
      const book = await prisma.book.update({
        where: { id: args.libro_id },
        data: { stock: args.stock_nuevo },
      });
      await prisma.stockMovement.create({
        data: { bookId: args.libro_id, type: 'ajuste', quantity: diff, reason: args.motivo || 'Ajuste de inventario' },
      });
      return { ok: true, titulo: book.title, stock_anterior: current.stock, stock_nuevo: args.stock_nuevo, diferencia: diff };
    }

    case 'ver_movimientos': {
      const since = new Date();
      since.setDate(since.getDate() - (args.dias || 30));
      const where = { createdAt: { gte: since } };
      if (args.libro_id) where.bookId = args.libro_id;
      if (args.tipo) where.type = args.tipo;
      const movs = await prisma.stockMovement.findMany({
        where,
        include: { book: { select: { title: true, author: true } } },
        orderBy: { createdAt: 'desc' },
        take: 50,
      });
      return movs.map(m => ({
        fecha: m.createdAt.toLocaleDateString('es-UY', { day:'2-digit', month:'2-digit', year:'numeric', hour:'2-digit', minute:'2-digit' }),
        tipo: m.type,
        cantidad: m.quantity,
        motivo: m.reason,
        libro: `${m.book.title} — ${m.book.author}`,
      }));
    }

    case 'estadisticas': {
      const [total, sinStock, conStockBajo, totalStock, movRecientes] = await Promise.all([
        prisma.book.count(),
        prisma.book.count({ where: { stock: 0 } }),
        prisma.book.findMany({ select: { title: true, author: true, stock: true, minStock: true } })
          .then(bs => bs.filter(b => b.stock > 0 && b.stock < b.minStock)),
        prisma.book.aggregate({ _sum: { stock: true } }),
        prisma.stockMovement.findMany({
          where: { createdAt: { gte: new Date(Date.now() - 7 * 86400000) }, type: 'salida' },
          include: { book: { select: { title: true } } },
          orderBy: { createdAt: 'desc' },
          take: 10,
        }),
      ]);

      // Top salidas últimos 30 días
      const topSalidas = await prisma.stockMovement.groupBy({
        by: ['bookId'],
        where: { type: 'salida', createdAt: { gte: new Date(Date.now() - 30 * 86400000) } },
        _sum: { quantity: true },
        orderBy: { _sum: { quantity: 'asc' } },
        take: 5,
      });

      return {
        total_libros: total,
        total_ejemplares: totalStock._sum.stock || 0,
        sin_stock: sinStock,
        stock_bajo: conStockBajo.length,
        alertas: conStockBajo.slice(0,5).map(b => `${b.title} (${b.stock}/${b.minStock})`),
        movimientos_ultima_semana: movRecientes.length,
      };
    }

    case 'editar_libro': {
      const data = {};
      if (args.titulo !== undefined) data.title = args.titulo;
      if (args.autor !== undefined) data.author = args.autor;
      if (args.precio !== undefined) data.price = args.precio;
      if (args.stock_minimo !== undefined) data.minStock = args.stock_minimo;
      if (args.ubicacion !== undefined) data.location = args.ubicacion;
      if (args.genero !== undefined) data.genre = args.genero;
      const book = await prisma.book.update({ where: { id: args.libro_id }, data });
      return { ok: true, titulo: book.title, cambios: Object.keys(data) };
    }

    default:
      return { error: `Herramienta desconocida: ${name}` };
  }
}

// ══════════════════════════════════════════════════════════════════════════
// API ROUTES
// ══════════════════════════════════════════════════════════════════════════

// Chat con agente — SSE streaming
app.post('/api/chat', async (req, res) => {
  const { message, history = [] } = req.body;
  if (!message?.trim()) return res.status(400).json({ error: 'Mensaje vacío' });

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');

  const send = (data) => res.write(`data: ${JSON.stringify(data)}\n\n`);

  const systemPrompt = `Sos el asistente de stock de una librería. Tenés acceso a herramientas para consultar y gestionar el inventario en tiempo real.

Comportamiento:
- Respondé en español rioplatense (vos, podés, etc.)
- Cuando el usuario pida hacer algo (agregar libro, registrar entrada/salida), hacelo usando las herramientas — no preguntes si querés hacerlo, hacelo directamente
- Si necesitás buscar un libro para operar sobre él, primero buscá con buscar_libros y luego usá el ID
- Presentá los resultados de forma clara y visual (usá emojis, tablas en texto, listas)
- Mostrá alertas de stock bajo proactivamente cuando sea relevante
- Si hay ambigüedad en un libro (varios resultados), mostralos y preguntá cuál
- Sé conciso pero útil. No rellenes con frases hechas.

Fecha y hora actual: ${new Date().toLocaleString('es-UY', { timeZone: 'America/Montevideo' })}`;

  const messages = [
    ...history.slice(-8).map(h => ({ role: h.role, content: h.content })),
    { role: 'user', content: message },
  ];

  try {
    // Loop de tool calls (el agente puede llamar múltiples herramientas)
    let currentMessages = [...messages];
    let finalText = '';
    let toolsUsed = [];
    let maxIterations = 6;

    while (maxIterations-- > 0) {
      const response = await openai.chat.completions.create({
        model: 'gpt-4o',
        messages: [{ role: 'system', content: systemPrompt }, ...currentMessages],
        tools: TOOLS,
        tool_choice: 'auto',
        stream: false, // first do tool calls, then stream final response
      });

      const msg = response.choices[0].message;

      if (msg.tool_calls && msg.tool_calls.length > 0) {
        // Ejecutar tool calls
        currentMessages.push(msg);
        const toolResults = [];

        for (const tc of msg.tool_calls) {
          const fnName = tc.function.name;
          const fnArgs = JSON.parse(tc.function.arguments);

          send({ type: 'tool_start', tool: fnName, args: fnArgs });

          const result = await executeTool(fnName, fnArgs);
          toolsUsed.push(fnName);

          send({ type: 'tool_done', tool: fnName, result });

          toolResults.push({
            role: 'tool',
            tool_call_id: tc.id,
            content: JSON.stringify(result),
          });
        }

        currentMessages.push(...toolResults);
        continue; // next iteration: let model generate final response
      }

      // No más tool calls — generar respuesta final con streaming
      finalText = msg.content || '';

      // Stream la respuesta final
      const stream = await openai.chat.completions.create({
        model: 'gpt-4o',
        messages: [{ role: 'system', content: systemPrompt }, ...currentMessages, { role: 'assistant', content: 'Entendido, voy a resumir:' }],
        stream: true,
        max_tokens: 800,
      });

      // Actually stream from beginning
      const streamFinal = await openai.chat.completions.create({
        model: 'gpt-4o',
        messages: [{ role: 'system', content: systemPrompt }, ...currentMessages],
        stream: true,
        max_tokens: 800,
      });

      let streamedText = '';
      for await (const chunk of streamFinal) {
        const delta = chunk.choices[0]?.delta?.content || '';
        if (delta) {
          streamedText += delta;
          send({ type: 'token', content: delta });
        }
      }

      finalText = streamedText;
      break;
    }

    send({ type: 'done', tools_used: [...new Set(toolsUsed)] });

  } catch (err) {
    console.error('[chat]', err.message);
    send({ type: 'error', message: err.message });
  } finally {
    res.end();
  }
});

// CRUD REST
app.get('/api/books', async (req, res) => {
  const { q, genre, page = 1, limit = 20 } = req.query;
  const where = {};
  if (q) where.OR = [
    { title: { contains: q, mode: 'insensitive' } },
    { author: { contains: q, mode: 'insensitive' } },
    { isbn: { contains: q } },
  ];
  if (genre) where.genre = genre;

  const [books, total] = await Promise.all([
    prisma.book.findMany({ where, orderBy: { title: 'asc' }, skip: (page-1)*limit, take: +limit }),
    prisma.book.count({ where }),
  ]);
  res.json({ books, total, page: +page, pages: Math.ceil(total/limit) });
});

app.get('/api/books/:id', async (req, res) => {
  const book = await prisma.book.findUnique({
    where: { id: req.params.id },
    include: { movements: { orderBy: { createdAt: 'desc' }, take: 20 } },
  });
  if (!book) return res.status(404).json({ error: 'Not found' });
  res.json(book);
});

app.post('/api/books', async (req, res) => {
  const { title, author, isbn, genre, publisher, year, price, stock, minStock, location } = req.body;
  const book = await prisma.book.create({
    data: {
      title, author, isbn: isbn||null, genre: genre||null,
      publisher: publisher||null, year: year||null, price: price||null,
      coverUrl: isbn ? `https://covers.openlibrary.org/b/isbn/${isbn}-M.jpg` : null,
      stock: stock||0, minStock: minStock||5, location: location||null,
    },
  });
  res.json(book);
});

app.patch('/api/books/:id', async (req, res) => {
  const book = await prisma.book.update({ where: { id: req.params.id }, data: req.body });
  res.json(book);
});

app.delete('/api/books/:id', async (req, res) => {
  await prisma.book.delete({ where: { id: req.params.id } });
  res.json({ ok: true });
});

app.post('/api/movements', async (req, res) => {
  const { bookId, type, quantity, reason } = req.body;
  const increment = type === 'entrada' ? quantity : type === 'salida' ? -quantity : quantity;
  const [movement, book] = await prisma.$transaction([
    prisma.stockMovement.create({ data: { bookId, type, quantity: increment, reason } }),
    prisma.book.update({ where: { id: bookId }, data: { stock: { increment } } }),
  ]);
  res.json({ movement, stock: book.stock });
});

app.get('/api/stats', async (req, res) => {
  const [total, sinStock, todos, ultMov] = await Promise.all([
    prisma.book.count(),
    prisma.book.count({ where: { stock: 0 } }),
    prisma.book.findMany({ select: { stock: true, minStock: true } }),
    prisma.stockMovement.findMany({
      where: { createdAt: { gte: new Date(Date.now() - 7*86400000) } },
      select: { type: true, quantity: true },
    }),
  ]);
  const stockBajo = todos.filter(b => b.stock > 0 && b.stock < b.minStock).length;
  const totalStock = todos.reduce((s, b) => s + b.stock, 0);
  const entradas7d = ultMov.filter(m => m.type==='entrada').reduce((s, m) => s + m.quantity, 0);
  const salidas7d = ultMov.filter(m => m.type==='salida').reduce((s, m) => s + Math.abs(m.quantity), 0);
  res.json({ total, sinStock, stockBajo, totalStock, entradas7d, salidas7d });
});

app.get('/api/genres', async (req, res) => {
  const genres = await prisma.book.findMany({ select: { genre: true }, distinct: ['genre'] });
  res.json(genres.map(g => g.genre).filter(Boolean).sort());
});

app.get('/health', (req, res) => res.json({ status: 'ok' }));

app.listen(PORT, () => console.log(`📚 LibroStock en http://localhost:${PORT}`));
