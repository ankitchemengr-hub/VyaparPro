import React from "react";
import { Switch, Route, Router as WouterRouter, useLocation } from "wouter";
import { PageErrorBoundary } from "@/components/page-error-boundary";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ApiError } from "@workspace/api-client-react";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import { AuthProvider } from "@/contexts/auth-context";
import { AppLayout } from "@/components/layout/app-layout";
import NotFound from "@/pages/not-found";
import Login from "@/pages/login";
import DemoStart from "@/pages/demo-start";
import PublicCatalog from "@/pages/public-catalog";
import CatalogFollowUp from "@/pages/catalog-follow-up";
import Dashboard from "@/pages/dashboard";
import Catalog from "@/pages/catalog";
import Billing from "@/pages/billing";
import Invoices from "@/pages/invoices";
import InvoiceDetail from "@/pages/invoice-detail";
import SalesReturn from "@/pages/sales-return";
import RecycleBin from "@/pages/recycle-bin";
 import Inventory from "@/pages/inventory";
import Brands from "@/pages/brands";
import ItemRegister from "@/pages/item-register";
import StockAdjustment from "@/pages/stock-adjustment";
import Customers from "@/pages/customers";
import CustomerProfile from "@/pages/customer-profile";
import InactiveCustomers from "@/pages/inactive-customers";
import Khatabook from "@/pages/khatabook";
import SupplierSettle from "@/pages/supplier-settle";
import CcAccount from "@/pages/cc-account";
import StockInvestment from "@/pages/stock-investment";
import BooksAudit from "@/pages/books-audit";
import Payments from "@/pages/payments";
import Rewards from "@/pages/rewards";
import Manufacturing from "@/pages/manufacturing";
import Purchases from "@/pages/purchases";
import SmartOrder from "@/pages/smart-order";
import Reports from "@/pages/reports";
import Settings from "@/pages/settings";
import Users from "@/pages/users";
import MyAccount from "@/pages/my-account";
import Accounts from "@/pages/accounts";
import CashBook from "@/pages/cashbook";
import Workers from "@/pages/workers";
import Expenses from "@/pages/expenses";
import Bom from "@/pages/bom";
import MyOrders from "@/pages/my-orders";
import CustomerOrdersAdmin from "@/pages/customer-orders";
import CustomerOrderDetail from "@/pages/customer-order-detail";
import CustomerHome, { CustomerOrdersTrack } from "@/pages/customer-home";
import Subscriptions from "@/pages/subscriptions";
import Menu from "@/pages/menu";
import SalesmanOrders from "@/pages/salesman-orders";
import Commission from "@/pages/commission";
import SalesmanDashboard from "@/pages/salesman-dashboard";
import MyStatement from "@/pages/my-statement";
import BackupRestore from "@/pages/backup-restore";
import PaymentSync from "@/pages/payment-sync";
import AutoManufacture from "@/pages/auto-manufacture";
import MaterialReceived from "@/pages/material-received";
import PriceList from "@/pages/price-list";
import Quotations from "@/pages/quotations";
import Transporters from "@/pages/transporters";
import Vehicles from "@/pages/vehicles";
import Dispatches from "@/pages/dispatches";

// Bare `new QueryClient()` used React Query's raw defaults: 3 retries with
// exponential backoff (1s, 2s, 4s...) on every failed query — including 401s
// and 404s that retrying can never fix. On a phone's imperfect connection
// that added up to ~7s of silent retrying before a page either showed data
// late or gave up into a "not found" state, which read as slow and flaky
// ("appears on one refresh, disappears on the next"). Client errors (4xx)
// fail fast now; only transient/server errors get a couple of retries.
const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      retry: (failureCount, error) => {
        if (error instanceof ApiError && error.status >= 400 && error.status < 500) return false;
        return failureCount < 2;
      },
    },
  },
});

function ProtectedRoutes() {
  const [location] = useLocation();
  return (
    <AppLayout>
      <PageErrorBoundary key={location}>
      <Switch>
        <Route path="/" component={Dashboard} />
        <Route path="/menu" component={Menu} />
        <Route path="/home" component={CustomerHome} />
        <Route path="/track-orders" component={CustomerOrdersTrack} />
        <Route path="/catalog" component={Catalog} />
        <Route path="/salesman-orders" component={SalesmanOrders} />
        <Route path="/salesman-dashboard" component={SalesmanDashboard} />
        <Route path="/commission" component={Commission} />
        <Route path="/billing" component={Billing} />
        <Route path="/invoices">{() => <Invoices />}</Route>
        <Route path="/invoices/:id" component={InvoiceDetail} />
        <Route path="/sales-return" component={SalesReturn} />
        <Route path="/recycle-bin" component={RecycleBin} />
        <Route path="/quotations" component={Quotations} />
        <Route path="/inventory" component={Inventory} />
        <Route path="/inventory" component={Inventory} />
        <Route path="/item-register" component={ItemRegister} />
        <Route path="/brands" component={Brands} />
        <Route path="/stock-adjustment" component={StockAdjustment} />
        <Route path="/customers" component={Customers} />
        <Route path="/customers/inactive" component={InactiveCustomers} />
        <Route path="/catalog-follow-up" component={CatalogFollowUp} />
        <Route path="/customers/:id" component={CustomerProfile} />
        <Route path="/khatabook" component={Khatabook} />
        <Route path="/supplier-settle" component={SupplierSettle} />
        <Route path="/cc-account" component={CcAccount} />
        <Route path="/stock-investment" component={StockInvestment} />
        <Route path="/books-audit" component={BooksAudit} />
        <Route path="/payments" component={Payments} />
        <Route path="/rewards" component={Rewards} />
        <Route path="/manufacturing" component={Manufacturing} />
        <Route path="/bom" component={Bom} />
        <Route path="/purchases" component={Purchases} />
        <Route path="/smart-order" component={SmartOrder} />
        <Route path="/reports" component={Reports} />
        <Route path="/accounts" component={Accounts} />
        <Route path="/cashbook" component={CashBook} />
        <Route path="/workers" component={Workers} />
        <Route path="/expenses" component={Expenses} />
        <Route path="/settings" component={Settings} />
        <Route path="/backup-restore" component={BackupRestore} />
        <Route path="/payment-sync" component={PaymentSync} />
        <Route path="/auto-manufacture" component={AutoManufacture} />
        <Route path="/material-received" component={MaterialReceived} />
        <Route path="/price-list" component={PriceList} />
        <Route path="/users" component={Users} />
        <Route path="/my-account" component={MyAccount} />
        <Route path="/my-orders" component={MyOrders} />
        <Route path="/my-statement" component={MyStatement} />
        <Route path="/customer-orders" component={CustomerOrdersAdmin} />
        <Route path="/customer-orders/:id" component={CustomerOrderDetail} />
        <Route path="/subscriptions" component={Subscriptions} />
        <Route path="/transporters" component={Transporters} />
        <Route path="/vehicles" component={Vehicles} />
        <Route path="/dispatches" component={Dispatches} />
        <Route component={NotFound} />
      </Switch>
      </PageErrorBoundary>
    </AppLayout>
  );
}

function Router() {
  return (
    <Switch>
      <Route path="/login" component={Login} />
      <Route path="/demo" component={DemoStart} />
      {/* A customer's own catalog link — no login. */}
      <Route path="/c/:token" component={PublicCatalog} />
      <Route path="/*" component={ProtectedRoutes} />
    </Switch>
  );
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <AuthProvider>
          <WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, "")}>
            <Router />
          </WouterRouter>
        </AuthProvider>
        <Toaster />
      </TooltipProvider>
    </QueryClientProvider>
  );
}

export default App;
