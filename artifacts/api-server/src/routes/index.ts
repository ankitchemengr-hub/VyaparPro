import { Router, type IRouter } from "express";
import healthRouter from "./health";
import authRouter from "./auth";
import systemRouter from "./system";
import usersRouter from "./users";
import productsRouter from "./products";
import brandsRouter from "./brands";
import entitiesRouter from "./entities";
import invoicesRouter from "./invoices";
import salesReturnsRouter from "./sales-returns";
import purchasesRouter from "./purchases";
import smartOrderRouter from "./smart-order";
import paymentsRouter from "./payments";
import rewardsRouter from "./rewards";
import manufacturingRouter from "./manufacturing";
import assembliesRouter from "./assemblies";
import jobCardsRouter from "./job-cards";
import commissionSettingsRouter from "./commission-settings";
import materialTransfersRouter from "./material-transfers";
import autoManufactureRouter from "./auto-manufacture";
import dashboardRouter from "./dashboard";
import accountsRouter from "./accounts";
import workersRouter from "./workers";
import expensesRouter from "./expenses";
import customerOrdersRouter from "./customer-orders";
import customerFollowUpsRouter from "./customer-follow-ups";
import reportsRouter from "./reports";
import commissionsRouter from "./commissions";
import subscriptionsRouter from "./subscriptions";
import settingsRouter from "./settings";
import gstinRouter from "./gstin";
import transportRouter from "./transport";
import whatsappRouter from "./whatsapp";
import khatabookRouter from "./khatabook";
import supplierSettleRouter from "./supplier-settle";
import ccAccountRouter from "./cc-account";
import stockInvestmentRouter from "./stock-investment";
import booksRouter from "./books";
import booksTallyRouter from "./books-tally";
import dataImportRouter from "./data-import";
import gstReturnsRouter from "./gst-returns";
import bankReconRouter from "./bank-recon";
import chequesRouter from "./cheques";
import godownsRouter from "./godowns";
import batchesRouter from "./batches";
import purchaseReturnsRouter from "./purchase-returns";
import systemAdminRouter from "./system-admin";
import portalRouter from "./portal";
import nonGstCleanupRouter from "./non-gst-cleanup";
import planOffersRouter from "./plan-offers";
import myPlanRouter from "./my-plan";
import seenRouter from "./seen";
import demoRouter, { demoReadOnly } from "./demo";
import siteVideosRouter from "./site-videos";
import catalogLinksRouter, { publicCatalogRouter } from "./catalog-links";
import { planGate } from "../lib/plan-features";
import { requireAuth } from "../lib/tenant";
import { restrictGstAccountant } from "../lib/gst-access";

const router: IRouter = Router();

// Public routes (no session required).
router.use(healthRouter);
// Live demo login is read-only everywhere — before every router that writes.
router.use(demoReadOnly);
router.use(demoRouter);
router.use(systemRouter);
router.use(authRouter);
// Read-only GST-only CA login: allowlist of GET endpoints, everything else 403.
// Mounted before portalRouter too, since several of its authenticated routes
// (custom domain, subscription) have no role check of their own.
router.use(restrictGstAccountant);
// Mostly public (marketing site + self-serve signup + payment webhooks) —
// its two "my-*" routes check auth themselves via getCompanyId(req), same
// as every route below the requireAuth gate does internally.
router.use(portalRouter);
// Website Videos: public list for the website; add / edit is super_admin
// (checked on each route).
router.use(siteVideosRouter);
// Customer catalog links (/c/<token>): public, the token is the key.
router.use(publicCatalogRouter);

// Everything below requires an authenticated session. This is the single choke
// point that guarantees no data route can be reached anonymously, and exposes
// req.companyId / req.isSuperAdmin to downstream handlers.
router.use(requireAuth);
// Subscription package: features and logins outside the company's plan → 403.
router.use(planGate);
router.use(myPlanRouter);
router.use(seenRouter);

router.use(usersRouter);
router.use(productsRouter);
router.use(brandsRouter);
router.use(entitiesRouter);
router.use(invoicesRouter);
router.use(salesReturnsRouter);
router.use(purchasesRouter);
router.use(smartOrderRouter);
router.use(paymentsRouter);
router.use(rewardsRouter);
router.use(manufacturingRouter);
router.use(assembliesRouter);
router.use(jobCardsRouter);
router.use(materialTransfersRouter);
router.use(autoManufactureRouter);
router.use(dashboardRouter);
router.use(accountsRouter);
router.use(workersRouter);
router.use(expensesRouter);
router.use(customerOrdersRouter);
router.use(customerFollowUpsRouter);
router.use(catalogLinksRouter);
router.use(reportsRouter);
router.use(commissionsRouter);
router.use(commissionSettingsRouter);
// settings + gstin are mounted BEFORE subscriptions: the subscriptions router
// installs a path-less super_admin guard, so anything mounted after it would be
// 403'd for company-scoped users. Print/app settings must be readable by every
// authenticated role (e.g. salesmen printing invoices).
router.use(settingsRouter);
router.use(gstinRouter);
router.use(transportRouter);
router.use(whatsappRouter);
router.use(khatabookRouter);
router.use(supplierSettleRouter);
router.use(ccAccountRouter);
router.use(stockInvestmentRouter);
router.use(booksRouter);
router.use(booksTallyRouter);
router.use(dataImportRouter);
router.use(gstReturnsRouter);
router.use(bankReconRouter);
router.use(chequesRouter);
router.use(godownsRouter);
router.use(batchesRouter);
router.use(purchaseReturnsRouter);
// Company-admin-only; mounted before the subscriptions super_admin guard.
router.use(nonGstCleanupRouter);
// Mounted before subscriptions: the subscriptions router installs a path-less
// super_admin guard, so anything after it is 403'd for company admins. These
// backup routes are company-admin-only and must stay reachable.
router.use(systemAdminRouter);
// Plans & Offers — super_admin only, each route guarded on its own path.
router.use(planOffersRouter);
router.use(subscriptionsRouter);

export default router;
