// One Assemble Item run, inside the caller's transaction: a 'done'
// production workload card, raw materials consumed per the BOM, and the
// output added straight to the product's stock (Inventory). Keeping some of
// it in a godown is a Godown transfer (routes/godowns.ts). Used by POST /manufacturing/assemble and by Job Cards'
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

  // Made → in stock right away.
  await client.query(
    `INSERT INTO stock_movements (company_id, product_id, type, quantity, reason, reference_id, reference_type, user_id)
     VALUES ($1, $2, 'inward', $3, 'Manufactured (Assemble)', $4, 'workload', $5)`,
    [companyId, bom.finishedProductId, outputUnits, cardId, userId],
  );
  await client.query(
    `UPDATE products SET current_stock = current_stock + $1 WHERE id = $2 AND company_id = $3`,
    [outputUnits, bom.finishedProductId, companyId],
  );
  return { cardId, outputUnits };
}
