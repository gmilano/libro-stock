import { PrismaClient } from '@prisma/client';
import pg from 'pg';
import { PrismaPg } from '@prisma/adapter-pg';

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const adapter = new PrismaPg(pool);
const prisma = new PrismaClient({ adapter });

const BOOKS = [
  { title: 'Rayuela', author: 'Julio Cortázar', isbn: '9789500396066', genre: 'Novela', publisher: 'Sudamericana', year: 1963, price: 850, stock: 12, minStock: 5 },
  { title: 'Cien años de soledad', author: 'Gabriel García Márquez', isbn: '9780307474728', genre: 'Novela', publisher: 'Sudamericana', year: 1967, price: 980, stock: 3, minStock: 5, location: 'Estante B-2' },
  { title: 'El Aleph', author: 'Jorge Luis Borges', isbn: '9789500392600', genre: 'Cuento', publisher: 'Emecé', year: 1949, price: 720, stock: 0, minStock: 3, location: 'Estante A-1' },
  { title: 'Ficciones', author: 'Jorge Luis Borges', isbn: '9789500392594', genre: 'Cuento', publisher: 'Emecé', year: 1944, price: 780, stock: 7, minStock: 5, location: 'Estante A-1' },
  { title: 'La casa de los espíritus', author: 'Isabel Allende', isbn: '9788401352836', genre: 'Novela', publisher: 'Plaza & Janés', year: 1982, price: 890, stock: 5, minStock: 5, location: 'Estante C-3' },
  { title: 'Sapiens', author: 'Yuval Noah Harari', isbn: '9786071614766', genre: 'No ficción', publisher: 'Debate', year: 2011, price: 1200, stock: 15, minStock: 8, location: 'Estante D-1' },
  { title: 'El nombre del viento', author: 'Patrick Rothfuss', isbn: '9788401337796', genre: 'Fantasía', publisher: 'Plaza & Janés', year: 2007, price: 1350, stock: 2, minStock: 5, location: 'Estante E-2' },
  { title: 'Harry Potter y la piedra filosofal', author: 'J.K. Rowling', isbn: '9788498383621', genre: 'Fantasía', publisher: 'Salamandra', year: 1997, price: 950, stock: 20, minStock: 10, location: 'Estante E-1' },
  { title: 'Don Quijote de la Mancha', author: 'Miguel de Cervantes', isbn: '9788424116118', genre: 'Clásico', publisher: 'Espasa', year: 1605, price: 1100, stock: 4, minStock: 3, location: 'Estante A-4' },
  { title: 'El principito', author: 'Antoine de Saint-Exupéry', isbn: '9788498381498', genre: 'Infantil', publisher: 'Salamandra', year: 1943, price: 550, stock: 18, minStock: 10, location: 'Estante F-1' },
  { title: 'Cosmos', author: 'Carl Sagan', isbn: '9786077351214', genre: 'Ciencia', publisher: 'Planeta', year: 1980, price: 1300, stock: 6, minStock: 5, location: 'Estante D-2' },
  { title: 'El médico', author: 'Noah Gordon', isbn: '9788425341502', genre: 'Novela histórica', publisher: 'B de Bolsillo', year: 1986, price: 800, stock: 0, minStock: 3, location: 'Estante C-1' },
  { title: 'Crimen y castigo', author: 'Fiódor Dostoyevski', isbn: '9788413624211', genre: 'Clásico', publisher: 'Espasa', year: 1866, price: 900, stock: 8, minStock: 4, location: 'Estante A-3' },
  { title: '1984', author: 'George Orwell', isbn: '9789500434393', genre: 'Distopía', publisher: 'Destino', year: 1949, price: 820, stock: 11, minStock: 6, location: 'Estante B-1' },
  { title: 'Fahrenheit 451', author: 'Ray Bradbury', isbn: '9788490708569', genre: 'Distopía', publisher: 'Planeta', year: 1953, price: 750, stock: 1, minStock: 4, location: 'Estante B-1' },
  { title: 'La sombra del viento', author: 'Carlos Ruiz Zafón', isbn: '9788408163435', genre: 'Novela', publisher: 'Planeta', year: 2001, price: 1050, stock: 9, minStock: 5, location: 'Estante C-2' },
  { title: 'El hobbit', author: 'J.R.R. Tolkien', isbn: '9788445076552', genre: 'Fantasía', publisher: 'Minotauro', year: 1937, price: 880, stock: 14, minStock: 8, location: 'Estante E-1' },
  { title: 'Dune', author: 'Frank Herbert', isbn: '9780441013593', genre: 'Ciencia Ficción', publisher: 'Ace Books', year: 1965, price: 1400, stock: 3, minStock: 5, location: 'Estante E-3' },
  { title: 'Brevísima historia del tiempo', author: 'Stephen Hawking', isbn: '9788408173274', genre: 'Ciencia', publisher: 'Crítica', year: 1988, price: 950, stock: 7, minStock: 4, location: 'Estante D-2' },
  { title: 'El túnel', author: 'Ernesto Sábato', isbn: '9789500394376', genre: 'Novela', publisher: 'Sudamericana', year: 1948, price: 680, stock: 6, minStock: 3, location: 'Estante B-3' },
];

console.log('🌱 Seeding...');
let created = 0;

for (const b of BOOKS) {
  const coverUrl = `https://covers.openlibrary.org/b/isbn/${b.isbn}-M.jpg`;
  const book = await prisma.book.upsert({
    where: { isbn: b.isbn },
    update: {},
    create: { ...b, coverUrl },
  });

  // Movimiento inicial
  if (b.stock > 0) {
    const exists = await prisma.stockMovement.count({ where: { bookId: book.id } });
    if (!exists) {
      await prisma.stockMovement.create({
        data: { bookId: book.id, type: 'entrada', quantity: b.stock, reason: 'Stock inicial' },
      });
    }
  }
  created++;
}

// Algunos movimientos de ejemplo (ventas recientes)
const books = await prisma.book.findMany({ take: 10 });
const sampleMoves = [
  { idx: 0, type: 'salida', qty: 2, reason: 'Venta' },
  { idx: 1, type: 'salida', qty: 1, reason: 'Venta' },
  { idx: 4, type: 'salida', qty: 3, reason: 'Venta' },
  { idx: 6, type: 'entrada', qty: 5, reason: 'Reposición' },
  { idx: 9, type: 'salida', qty: 4, reason: 'Venta' },
];

for (const m of sampleMoves) {
  if (books[m.idx]) {
    const exists = await prisma.stockMovement.count({ where: { bookId: books[m.idx].id, type: m.type, reason: m.reason } });
    if (exists === 0) {
      await prisma.stockMovement.create({
        data: { bookId: books[m.idx].id, type: m.type, quantity: m.type === 'salida' ? -m.qty : m.qty, reason: m.reason },
      });
    }
  }
}

console.log(`✅ Seed completo: ${created} libros`);
await pool.end();
