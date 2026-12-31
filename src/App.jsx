import { BrowserRouter, Routes, Route } from 'react-router-dom'
import { StoreProvider } from './context/StoreContext'
import { ScrollManager } from './hooks/usePageHistoryState'
import AppLayout from './components/AppLayout'
import StoreSelectScreen from './screens/StoreSelectScreen'
import MainMenuScreen from './screens/MainMenuScreen'
import InvoiceScreen from './screens/InvoiceScreen'
import PriceAlertsScreen from './screens/PriceAlertsScreen'
import VendorScreen from './screens/VendorScreen'
import VendorDetailScreen from './screens/VendorDetailScreen'
import LedgerSetupScreen from './screens/LedgerSetupScreen'
import BulkPaymentScreen from './screens/BulkPaymentScreen'
import VatCheckScreen from './screens/VatCheckScreen'
import InvoiceCheckScreen from './screens/InvoiceCheckScreen'
import SpendingReportScreen from './screens/SpendingReportScreen'
import VendorPaymentReportScreen from './screens/VendorPaymentReportScreen'
import BackupScreen from './screens/BackupScreen'
import StaffScheduleScreen from './screens/StaffScheduleScreen'
import ReorderAlertScreen from './screens/ReorderAlertScreen'
import ConsumptionPatternScreen from './screens/ConsumptionPatternScreen'
import WasteReportScreen from './screens/WasteReportScreen'
import UsageReportScreen from './screens/UsageReportScreen'
import NotificationSettingsScreen from './screens/NotificationSettingsScreen'
import FeedbackScreen from './screens/FeedbackScreen'
import AskScreen from './screens/AskScreen'
import ChangeStorePinScreen from './screens/ChangeStorePinScreen'
import InventoryScreen from './screens/InventoryScreen'
import InventoryDetailScreen from './screens/InventoryDetailScreen'
import PriceTrendScreen from './screens/PriceTrendScreen'
import SettlementScreen from './screens/SettlementScreen'
import RecipeScreen from './screens/RecipeScreen'
import RecipeDetailScreen from './screens/RecipeDetailScreen'
import MatchingScreen from './screens/MatchingScreen'
import CostScreen from './screens/CostScreen'
import CostDetailScreen from './screens/CostDetailScreen'
import AdminPinScreen from './screens/AdminPinScreen'
import StockCountScreen from './screens/StockCountScreen'
import DispatchScreen from './screens/DispatchScreen'
import DispatchShiftFormScreen from './screens/DispatchShiftFormScreen'
import DispatchWorkerScreen from './screens/DispatchWorkerScreen'
import DispatchSourcesScreen from './screens/DispatchSourcesScreen'
import DispatchPaymentsScreen from './screens/DispatchPaymentsScreen'
import DispatchReportScreen from './screens/DispatchReportScreen'
import ConsolidatedScreen from './screens/ConsolidatedScreen'
import NoticesScreen from './screens/NoticesScreen'
import NoticeDetailScreen from './screens/NoticeDetailScreen'

export default function App() {
  return (
    <StoreProvider>
      <BrowserRouter>
        <ScrollManager />
        <Routes>
          <Route path="/" element={<StoreSelectScreen />} />
          <Route element={<AppLayout />}>
            <Route path="/menu" element={<MainMenuScreen />} />
            <Route path="/invoices" element={<InvoiceScreen />} />
            <Route path="/invoices/edit/:batchId" element={<InvoiceScreen />} />
            <Route path="/price-alerts" element={<PriceAlertsScreen />} />
            <Route path="/vendors" element={<VendorScreen />} />
            <Route path="/vendors/ledger-setup" element={<LedgerSetupScreen />} />
            <Route path="/vendors/bulk-payment" element={<BulkPaymentScreen />} />
            <Route path="/vendors/vat-check" element={<VatCheckScreen />} />
            <Route path="/vendors/invoice-check" element={<InvoiceCheckScreen />} />
            <Route path="/vendors/:vendorId" element={<VendorDetailScreen />} />
            <Route path="/spending-report" element={<SpendingReportScreen />} />
            <Route path="/vendor-payment-report" element={<VendorPaymentReportScreen />} />
            <Route path="/backup" element={<BackupScreen />} />
            <Route path="/staff-schedule" element={<StaffScheduleScreen />} />
            <Route path="/reorder-alerts" element={<ReorderAlertScreen />} />
            <Route path="/consumption-pattern" element={<ConsumptionPatternScreen />} />
            <Route path="/waste-report" element={<WasteReportScreen />} />
            <Route path="/usage-report" element={<UsageReportScreen />} />
            <Route path="/notification-settings" element={<NotificationSettingsScreen />} />
            <Route path="/feedback" element={<FeedbackScreen />} />
            <Route path="/ask" element={<AskScreen />} />
            <Route path="/change-pin" element={<ChangeStorePinScreen />} />
            <Route path="/admin-pin" element={<AdminPinScreen />} />
            <Route path="/stock-count" element={<StockCountScreen />} />
            <Route path="/dispatch" element={<DispatchScreen />} />
            <Route path="/dispatch/new" element={<DispatchShiftFormScreen />} />
            <Route path="/dispatch/edit/:shiftId" element={<DispatchShiftFormScreen />} />
            <Route path="/dispatch/workers/:workerId" element={<DispatchWorkerScreen />} />
            <Route path="/dispatch/sources" element={<DispatchSourcesScreen />} />
            <Route path="/dispatch-payments" element={<DispatchPaymentsScreen />} />
            <Route path="/dispatch-report" element={<DispatchReportScreen />} />
            <Route path="/consolidated" element={<ConsolidatedScreen />} />
            <Route path="/notices" element={<NoticesScreen />} />
            <Route path="/notices/:noticeId" element={<NoticeDetailScreen />} />
            <Route path="/inventory" element={<InventoryScreen />} />
            <Route path="/inventory/:itemName/:unit" element={<InventoryDetailScreen />} />
            <Route path="/price-trend" element={<PriceTrendScreen />} />
            <Route path="/settlement" element={<SettlementScreen />} />
            <Route path="/recipes" element={<RecipeScreen />} />
            <Route path="/recipes/:menuName" element={<RecipeDetailScreen />} />
            <Route path="/ingredient-matching" element={<MatchingScreen />} />
            <Route path="/cost" element={<CostScreen />} />
            <Route path="/cost/:menuName" element={<CostDetailScreen />} />
          </Route>
        </Routes>
      </BrowserRouter>
    </StoreProvider>
  )
}
