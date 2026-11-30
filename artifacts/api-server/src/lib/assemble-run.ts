// One Assemble Item run, inside the caller's transaction: a 'done'
// production workload card, raw materials consumed per the BOM, and the
// output added to the product's Ready Material line (it becomes stock only
// when dispatched). Used by POST /manufacturing/assemble and by Job Cards'
// "ready" entries (routes/job-cards.ts), so both show in Assembly History.

type Client = { query: (sql: string, params?: any[]) => Promise<{ rows: any[] }> };

export interface AssemblyBom {
  id: number;
  finishedProductId: number;
  outputQuantity: number | string;
}

export async function runAssembly(
  client: Client,
  p: {
    companyId: number;
    bom: AssemblyBom;
    batches: number;
    worker: { id: number; name: string };
    userId: number;
    /** When it was made — defaults to now. */
    at?: Date;
  },
): Promise<{ cardId: number; outputUnits: number }> {
  const { companyId, bom, batches, worker, userId } = p;
  const at = p.at ?? new Date();
  const outputUnits = Number(bom.outputQuantity) * Number(batches);

  const product = (await client.query(
    `SELECT name, unit FROM products WHERE company_id = $1 AND id = $2`,
    [companyId, bom.finishedProductId],
  )).rows[0];
  const bomItems = (await client.query(
    `SELECT material_product_id, quantity FROM bom_items WHERE company_id = $1 AND bom_id = $2 ORDER BY id`,
    [companyId, bom.id],
  )).rows;

  // No raw-material sufficiency check — Assemble always proceeds; raw
  // material may go negative and shows up as a shortage for Store/Purchasing.
  const cardRes = await client.query(
    `INSERT INTO workload_cards
       (company_id, product_id, target_qty, status, order_type, started_at, completed_at, worker_id, worker_name, bom_id, batches)
     VALUES ($1, $2, $3, 'done', 'production', $4, $4, $5, $6, $7, $8)
     RETURNING id`,
    [companyId, bom.finishedProductId, String(outputUnits), at, worker.id, worker.name, bom.id, String(batches)],
  );
  const cardId: number = cardRes.rows[0].id;

  for (const item of bomItems) {
    const consumeQty = Number(item.quantity) * Number(batches);
    await client.query(
      `INSERT INTO stock_movements (company_id, product_id, type, quantity, reason, reference_id, reference_type, user_id)
       VALUES ($1, $2, 'manufacturing_consume', $3, 'Manufacturing batch', $4, 'workload', $5)`,
      [companyId, item.material_product_id, consumeQty, cardId, userId],
    );
    await client.query(
      `UPDATE products SET current_stock = current_stock - $1 WHERE id = $2 AND company_id = $3`,
      [consumeQty, item.material_product_id, companyId],
    );
  }

  // A product keeps exactly one 'ready' line: add into it (this also nets a
  // negative deficit back toward zero) or start one.
  const existingReady = (await client.query(
    `SELECT id, qty, batches FROM ready_material_batches
     WHERE company_id = $1 AND product_id = $2 AND status = 'ready'
     ORDER BY created_at ASC LIMIT 1 FOR UPDATE`,
    [companyId, bom.finishedProductId],
  )).rows[0];
  if (existingReady) {
    const mergedQty = Number(existingReady.qty) + outputUnits;
    await client.query(
      `UPDATE ready_material_batches
       SET qty = $1, batches = $2, bom_id = $3, worker_id = $4, worker_name = $5,
           workload_card_id = $6, adjustment_reason = CASE WHEN $8 >= 0 THEN NULL ELSE adjustment_reason END,
           updated_at = NOW()
       WHERE id = $7`,
      [mergedQty, Number(existingReady.batches) + Number(batches), bom.id, worker.id, worker.name, cardId, existingReady.id, mergedQty],
    );
  } else {
    await client.query(
      `INSERT INTO ready_material_batches
         (company_id, bom_id, product_id, product_name, unit, qty, batches, worker_id, worker_name, workload_card_id, created_by_user_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [
        companyId, bom.id, bom.finishedProductId,
        product?.name ?? "", product?.unit ?? "QTY",
        outputUnits, batches, worker.id, worker.name, cardId, userId,
      ],
    );
  }
  return { cardId, outputUnits };
}
