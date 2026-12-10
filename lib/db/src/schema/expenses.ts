import { pgTable, text, serial, integer, numeric, boolean, timestamp, date, index, uniqueIndex } from "drizzle-orm/pg-core";

export const expenseCategoriesTable = pgTable("expense_categories", {
  id: serial("id").primaryKey(),
  companyId: integer("company_id").notNull(),
  name: text("name").notNull(),
  // direct = cost of making / buying the goods (counted before Gross
  // Profit); indirect = running the business (after Gross Profit). The
  // default for a new expense in this category — the entry can differ.
  expenseType: text("expense_type").notNull().default("indirect"),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("expense_categories_company_name_uq").on(t.companyId, t.name),
]);

export const expensesTable = pgTable("expenses", {
  id: serial("id").primaryKey(),
  companyId: integer("company_id").notNull(),
  date: date("date").notNull(),
  categoryId: integer("category_id").references(() => expenseCategoriesTable.id, { onDelete: "set null" }),
  categoryName: text("category_name").notNull(),
  // direct | indirect, chosen on the entry. Null on entries made before the
  // choice existed (and the auto "Discount" expenses) — counted as indirect.
  expenseType: text("expense_type"),
  amount: numeric("amount", { precision: 14, scale: 2 }).notNull(),
  paymentMode: text("payment_mode").notNull(), // cash | upi | bank
  // Which Cash Book account this expense was paid from. Nullable only for
  // rows created before this column existed; every new expense requires one
  // so it shows up as a real "out" entry in Cash Book (account_transactions).
  accountId: integer("account_id"),
  paidTo: text("paid_to"),
  notes: text("notes"),
  // Set only for the auto-created "Discount" expense mirroring an invoice's
  // billDiscount (see POST/PATCH /invoices) — lets that route find and
  // update/remove its own linked expense when the invoice is edited or
  // cancelled, instead of accumulating a stale or duplicate row.
  invoiceId: integer("invoice_id"),
  createdByUserId: integer("created_by_user_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("expenses_company_idx").on(t.companyId),
  index("expenses_date_idx").on(t.date),
  index("expenses_category_idx").on(t.categoryId),
]);

export type ExpenseCategory = typeof expenseCategoriesTable.$inferSelect;
export type Expense = typeof expensesTable.$inferSelect;
