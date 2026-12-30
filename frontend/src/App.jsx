import { lazy, Suspense } from "react";
import { BrowserRouter, Route, Routes } from "react-router-dom";
import AppLayout from "./layouts/AppLayout.jsx";
import ProtectedRoute from "./components/ProtectedRoute.jsx";
import AdminRoute from "./components/AdminRoute.jsx";
import { AuthProvider } from "./hooks/useAuth.jsx";
import { AttendanceAuthProvider } from "./hooks/useAttendanceAuth.jsx";
import { StoreFeaturesProvider } from "./hooks/useStoreFeatures.jsx";
import { AppBootLoader } from "./components/RequestState.jsx";
import ConnectionGuard from "./components/ConnectionGuard.jsx";
import PasswordRecoveryGate from "./components/PasswordRecoveryGate.jsx";
import StatusPage, { ServerErrorPage } from "./pages/StatusPage.jsx";

// Route-level chunks make the initial CRM shell fast; each screen is fetched
// only when it is opened instead of making every page block the first render.
const Dashboard = lazy(() => import("./pages/Dashboard.jsx"));
const CustomerDelete = lazy(() => import("./pages/CustomerDelete.jsx"));
const CustomerDetail = lazy(() => import("./pages/CustomerDetail.jsx"));
const CustomerEdit = lazy(() => import("./pages/CustomerEdit.jsx"));
const Customers = lazy(() => import("./pages/Customers.jsx"));
const Callbacks = lazy(() => import("./pages/Callbacks.jsx"));
const DatasetDetail = lazy(() => import("./pages/DatasetDetail.jsx"));
const DatasetList = lazy(() => import("./pages/DatasetList.jsx"));
const DatasetManagement = lazy(() => import("./pages/DatasetManagement.jsx"));
const ImportExcel = lazy(() => import("./pages/ImportExcel.jsx"));
const Notifications = lazy(() => import("./pages/Notifications.jsx"));
const Reminders = lazy(() => import("./pages/Reminders.jsx"));
const Reports = lazy(() => import("./pages/Reports.jsx"));
const OtpCheck = lazy(() => import("./pages/OtpCheck.jsx"));
const PaymentReceiptTest = lazy(() => import("./pages/PaymentReceiptTest.jsx"));
const PurchaseForm = lazy(() => import("./pages/PurchaseForm.jsx"));
const PurchaseHistory = lazy(() => import("./pages/PurchaseHistory.jsx"));
const PurchaseDetail = lazy(() => import("./pages/PurchaseDetail.jsx"));
const Payroll = lazy(() => import("./pages/Payroll.jsx"));
const Attendance = lazy(() => import("./pages/Attendance.jsx"));
const ManualAttendance = lazy(() => import("./pages/ManualAttendance.jsx"));
const Login = lazy(() => import("./pages/Login.jsx"));
const Sales = lazy(() => import("./pages/Sales.jsx"));
const Overtime = lazy(() => import("./pages/Overtime.jsx"));
const VisitForm = lazy(() => import("./pages/VisitForm.jsx"));
const VisitDetail = lazy(() => import("./pages/VisitDetail.jsx"));
const VisitDelete = lazy(() => import("./pages/VisitDelete.jsx"));
const AdminPanel = lazy(() => import("./pages/AdminPanel.jsx"));
const AdminUsers = lazy(() => import("./pages/AdminUsers.jsx"));
const AdminStores = lazy(() => import("./pages/AdminStores.jsx"));
const AdminTasks = lazy(() => import("./pages/AdminTasks.jsx"));
const AdminUserDetail = lazy(() => import("./pages/AdminUserDetail.jsx"));
const AdminUserForm = lazy(() => import("./pages/AdminUserForm.jsx"));
const AdminUserPassword = lazy(() => import("./pages/AdminUserPassword.jsx"));
const AdminUserDatasets = lazy(() => import("./pages/AdminUserDatasets.jsx"));

export default function App() {
  return (
    <BrowserRouter basename={import.meta.env.MODE === "pages" || import.meta.env.VITE_PAGES_BUILD === "true" ? import.meta.env.BASE_URL : "/"}>
      <ConnectionGuard>
      <AuthProvider>
        <Suspense fallback={<AppBootLoader label="Opening CRM page" />}>
        <PasswordRecoveryGate>
        <Routes>
          <Route path="/login" element={<Login />} />
          <Route path="/offline" element={<StatusPage kind="offline" />} />
          <Route path="/500" element={<ServerErrorPage />} />
          <Route
            path="/"
            element={
              <ProtectedRoute>
                <StoreFeaturesProvider>
                <AttendanceAuthProvider>
                  <AppLayout />
                </AttendanceAuthProvider>
                </StoreFeaturesProvider>
              </ProtectedRoute>
            }
          >
            <Route index element={<Dashboard />} />
            <Route path="dashboard" element={<Dashboard />} />
            <Route path="store-home" element={<section className="panel"><h1 className="h3">Store workspace</h1><p className="text-secondary mb-0">No sections are enabled for this store. Contact your Super Admin to update store access.</p></section>} />
            <Route path="datasets" element={<DatasetList />} />
            <Route path="datasets/:id" element={<DatasetDetail />} />
            <Route path="datasets/:id/rename" element={<DatasetManagement mode="rename" />} />
            <Route path="datasets/:id/delete" element={<DatasetManagement mode="delete" />} />
            <Route path="datasets/:datasetId/customers/:recordId" element={<CustomerDetail />} />
            <Route path="datasets/:datasetId/customers/:recordId/edit" element={<CustomerEdit />} />
            <Route path="datasets/:datasetId/customers/:recordId/delete" element={<CustomerDelete />} />
            <Route path="customers" element={<Customers />} />
            <Route path="customers/:id" element={<CustomerDetail />} />
            <Route path="callbacks" element={<Callbacks />} />
            <Route path="import" element={<ImportExcel />} />
            <Route path="reminders" element={<Reminders />} />
            <Route path="notifications" element={<Notifications />} />
            <Route path="reports" element={<Reports />} />
            <Route path="otp-check" element={<AdminRoute><OtpCheck /></AdminRoute>} />
            <Route path="payment-receipt-test" element={<AdminRoute><PaymentReceiptTest /></AdminRoute>} />
            <Route path="purchases" element={<PurchaseHistory />} />
            <Route path="purchases/new" element={<PurchaseForm />} />
            <Route path="purchases/:id" element={<PurchaseDetail />} />
            <Route path="payroll" element={<Payroll />} />
            <Route path="payroll/:section" element={<Payroll />} />
            <Route path="attendance" element={<Attendance view="attendance" />} />
            <Route path="attendance/overview" element={<Attendance view="overview" />} />
            <Route path="attendance/timesheet" element={<Attendance view="timesheet" />} />
            <Route path="attendance/profile" element={<Attendance view="profile" />} />
            <Route path="attendance/approvals" element={<Attendance view="approvals" />} />
            <Route path="attendance/overtime" element={<Attendance view="overtime" />} />
            <Route path="attendance/employees" element={<Attendance view="employees" />} />
            <Route path="attendance/manual" element={<AdminRoute><ManualAttendance /></AdminRoute>} />
            <Route path="attendance/manual/records" element={<AdminRoute><ManualAttendance view="records" /></AdminRoute>} />
            <Route path="sales" element={<Sales />} />
            <Route path="overtime" element={<Overtime />} />
            <Route path="sales/visits/add" element={<VisitForm />} />
            <Route path="sales/visits/:visitId" element={<VisitDetail />} />
            <Route path="sales/visits/:visitId/edit" element={<VisitForm />} />
            <Route path="sales/visits/:visitId/delete" element={<VisitDelete />} />
            <Route path="admin-panel" element={<AdminRoute><AdminPanel /></AdminRoute>} />
            <Route path="admin-panel/users" element={<AdminRoute><AdminUsers /></AdminRoute>} />
            <Route path="admin-panel/stores" element={<AdminRoute><AdminStores /></AdminRoute>} />
            <Route path="admin-panel/tasks" element={<AdminRoute><AdminTasks /></AdminRoute>} />
            <Route path="admin-panel/users/add" element={<AdminRoute><AdminUserForm /></AdminRoute>} />
            <Route path="admin-panel/users/:userId" element={<AdminRoute><AdminUserDetail /></AdminRoute>} />
            <Route path="admin-panel/users/:userId/edit" element={<AdminRoute><AdminUserForm /></AdminRoute>} />
            <Route path="admin-panel/users/:userId/password" element={<AdminRoute><AdminUserPassword /></AdminRoute>} />
            <Route path="admin-panel/users/:userId/datasets" element={<AdminRoute><AdminUserDatasets /></AdminRoute>} />
            <Route path="admin-panel/users/:userId/tasks" element={<AdminRoute><AdminTasks /></AdminRoute>} />
          </Route>
          <Route path="*" element={<StatusPage />} />
        </Routes>
        </PasswordRecoveryGate>
        </Suspense>
      </AuthProvider>
      </ConnectionGuard>
    </BrowserRouter>
  );
}
