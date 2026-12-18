import { useEffect, useMemo, useRef, useState } from "react";
import { AgGridReact } from "@ag-grid-community/react";
import { Button, Checkbox } from "antd";
import { ReloadOutlined, FileExcelOutlined } from "@ant-design/icons";
import { Link } from "react-router-dom";
import "ag-grid-community/styles/ag-grid.css";
import "ag-grid-community/styles/ag-theme-alpine.css";
import "ag-grid-enterprise";
import axios from "axios";
import API_ENDPOINTS from "../config";
import { formatCurrency } from "../Utils/CurrencyFormatter";
import { sizeColumnsForHeader } from "../Utils/agGridColumnSizing";
import { useFilteredTotalsRow } from "../Utils/useFilteredTotalsRow";
import GridToolbar from "../Utils/GridToolbar";
import { getCellCopyContextMenuItems } from "../Utils/agGridCellCopy";
import { dedupeProjectRows } from "../Utils/projectRows";

// Accounting-style negative display: (1,234.56) instead of -1,234.56, in red.
const formatSignedCurrency = (value) => {
  if (!value) return "";
  const formatted = formatCurrency(Math.abs(value));
  return value < 0 ? `(${formatted})` : formatted;
};
const negativeRedCellStyle = (params) => (params.value < 0 ? { color: "red" } : null);

// Company-wide summary — one flat row per employee (no grouping/drill-down),
// each numeric column a pre-aggregated total across that employee's own
// projects/invoices/payroll/adjustments/expenses. Deliberately a separate,
// self-contained component from Reconciliation/FinalReportDetails.jsx so
// this dashboard can't disturb the already-working per-employee tab.
export default function CompanyFinalReportDetails() {
  const gridRef = useRef(null);
  const [rowData, setRowData] = useState([]);
  const [loading, setLoading] = useState(false);
  const [searchText, setSearchText] = useState("");
  const [showNewHires, setShowNewHires] = useState(false);

  useEffect(() => {
    fetchData();
  }, []);

  const fetchEmployeeSummary = async (employee) => {
    const employeeName =
      employee.firstName || employee.lastName
        ? `${employee.firstName || ""} ${employee.lastName || ""}`.trim()
        : employee.name || "";

    const [{ data: rawProjects }, { data: bills }] = await Promise.all([
      axios.get(API_ENDPOINTS.projectsByEmployeeId(employee.employeeId)),
      axios.get(API_ENDPOINTS.getBillsForEmployee(employee.employeeId)),
    ]);
    // projectsByEmployeeId is one row per (project, work order) — a project
    // with several work orders (e.g. one ending 9/30, its replacement
    // starting 10/1) comes back as two rows for the same projectId. Left
    // as-is, the loop below would fetch and sum that project's invoices
    // twice, double-counting Total Hours/Paid Hours/Total Invoice Amount
    // (and everything derived from them, like Net). Dedupe to each
    // project's one effective work order first (see Utils/projectRows.js).
    const projects = dedupeProjectRows(rawProjects || []);

    let totalHours = 0;
    let paidHours = 0;
    let totalInvoiceAmount = 0;
    let invoicesPaid = 0;

    await Promise.all(
      (projects || []).map(async (project) => {
        const { data: invoices } = await axios.get(
          API_ENDPOINTS.getInvoicesForProject(project.projectId),
        );
        const paidInvoices = invoices.filter((inv) => inv.status === "Paid");

        const projectHours = invoices.reduce((sum, inv) => sum + (inv.hours || 0), 0);
        const projectPaidHours = paidInvoices.reduce((sum, inv) => sum + (inv.hours || 0), 0);

        totalHours += projectHours;
        paidHours += projectPaidHours;
        totalInvoiceAmount += invoices.reduce((sum, inv) => sum + (inv.total || 0), 0);
        invoicesPaid += paidInvoices.reduce((sum, inv) => sum + (inv.total || 0), 0);
      }),
    );

    // Match Reconciliation/FinalReportDetails.jsx (the per-employee FINAL
    // REPORT tab): Employee Pay/Employee Pay Paid come from the bills
    // table (one bill per assignment per invoice, already scoped to this
    // employee) rather than invoice hours × wage. Employee Pay is every
    // bill for the employee; Employee Pay Paid is just the bills whose
    // invoice has cleared (status !== "Created", i.e. "Invoice Cleared"
    // or "Paid").
    const clearedBills = (bills || []).filter((bill) => bill.status !== "Created");
    const employeePay = (bills || []).reduce((sum, bill) => sum + (bill.total || 0), 0);
    const incomePaid = clearedBills.reduce((sum, bill) => sum + (bill.total || 0), 0);

    const { data: payrolls } = await axios.get(API_ENDPOINTS.getPayrollsForEmp(employee.employeeId));
    const payrollTotal = (payrolls || []).reduce((sum, p) => sum + (p.totalPaid || 0), 0);
    const employerTax = (payrolls || []).reduce((sum, p) => sum + (p.employerLiability || 0), 0);
    // Medical deduction withheld from the employee's paycheck, shown for
    // visibility — already funds part of Health Insurance below, so it's
    // not separately added to Total Payment (would double-count it).
    const payrollDeductions = (payrolls || []).reduce((sum, p) => sum + (p.deductions || 0), 0);

    const { data: adjustments } = await axios.get(
      `${API_ENDPOINTS.findAdjustmentsByEmployeeId}?id=${employee.employeeId}`,
    );
    // Paid: money the employee received via adjustment (they're the "to").
    // Received: money the employee is owed back via adjustment — they
    // fronted it themselves (they're the "from").
    const adjustmentsPaid = (adjustments || [])
      .filter((a) => Number(a.toId) === Number(employee.employeeId))
      .reduce((sum, a) => sum + Math.abs(a.amount || 0), 0);
    const adjustmentsReceived = (adjustments || [])
      .filter((a) => Number(a.fromId) === Number(employee.employeeId))
      .reduce((sum, a) => sum + Math.abs(a.amount || 0), 0);

    const { data: expenseRecords } = await axios.get(
      API_ENDPOINTS.getExpensesForEmployee(employee.employeeId),
    );
    // Company Expenses: everything spent on/for the employee, reimbursable
    // or not. Expenses: just the reimbursable portion — money the EMPLOYEE
    // owes back to the company (not money paid to them), so it's excluded
    // from Total Payment and instead counted as a deduction in Net below.
    const companyExpenses = (expenseRecords || []).reduce(
      (sum, e) => sum + (e.amount || 0),
      0,
    );
    const expenses = (expenseRecords || [])
      .filter((e) => e.reimbursable)
      .reduce((sum, e) => sum + (e.amount || 0), 0);
    const nonReimbursableExpenses = companyExpenses - expenses;

    const { data: healthInsuranceRecords } = await axios.get(
      API_ENDPOINTS.getHealthInsuranceForEmp(employee.employeeId),
    );
    // Displayed as its full raw premium amount — the employee's own
    // payroll medical deduction already funds part of it, so Total
    // Payment below counts this once (not this + payrollDeductions
    // separately, which would double-count that portion).
    const healthInsurance = (healthInsuranceRecords || []).reduce(
      (sum, h) => sum + (h.total || 0),
      0,
    );

    const totalPayment = payrollTotal + adjustmentsPaid + healthInsurance;

    // Match Reconciliation/FinalReportDetails.jsx (the per-employee FINAL
    // REPORT tab): Income/Income Paid include adjustments the employee is
    // owed back (they fronted the money — they're the "from"), not just
    // project pay. Adjustments have no paid/unpaid split, so the full
    // amount counts toward both Income and Income Paid there.
    const income = employeePay + adjustmentsReceived;
    const incomePaidTotal = incomePaid + adjustmentsReceived;
    // Reimbursable expenses are money the employee owes the company, so
    // they reduce the balance the company still owes the employee too,
    // not just Net.
    const balance = income - totalPayment - expenses;

    return {
      employeeId: employee.employeeId,
      employeeName,
      employeeRecord: employee,
      totalHours,
      paidHours,
      totalInvoiceAmount,
      invoicesPaid,
      employeePay: income,
      incomePaid: incomePaidTotal,
      payrollPaid: payrollTotal,
      payrollDeductions,
      totalPayment,
      adjustmentsPaid,
      adjustmentsReceived,
      companyExpenses,
      expenses,
      nonReimbursableExpenses,
      healthInsurance,
      employerTax,
      // Net = Invoice Amount (revenue billed to the client) - Employee Pay
      // - Employer Tax - Non-Reimbursable Expenses. This is the company's
      // margin on the employee: what was billed out, minus what the
      // employee is paid and what the company itself absorbed in tax/cost.
      net: totalInvoiceAmount - income - employerTax - nonReimbursableExpenses,
      balance,
      balancePaid: incomePaidTotal - totalPayment - expenses,
    };
  };

  const fetchData = async () => {
    setLoading(true);
    try {
      const { data: employees } = await axios.get(API_ENDPOINTS.getAllEmployees);
      const summaries = await Promise.all((employees || []).map(fetchEmployeeSummary));
      setRowData(summaries);
    } catch (error) {
      console.error("Error fetching company report data:", error);
    } finally {
      setLoading(false);
    }
  };

  const filterData = () => {
    const visibleRows = showNewHires
      ? rowData
      : rowData.filter((row) => row.employeeRecord?.status !== "NewHires");

    if (!searchText) return visibleRows;
    return visibleRows.filter((row) =>
      Object.entries(row).some(
        ([key, value]) =>
          key !== "employeeRecord" &&
          String(value).toLowerCase().includes(searchText.toLowerCase()),
      ),
    );
  };

  const onBtnExportDataAsExcel = () => {
    if (gridRef.current) {
      gridRef.current.exportDataAsExcel();
    }
  };

  const sumCompanyRows = (rows, label) => ({
    employeeName: label,
    totalInvoiceAmount: rows.reduce((sum, row) => sum + (row.totalInvoiceAmount || 0), 0),
    invoicesPaid: rows.reduce((sum, row) => sum + (row.invoicesPaid || 0), 0),
    employeePay: rows.reduce((sum, row) => sum + (row.employeePay || 0), 0),
    incomePaid: rows.reduce((sum, row) => sum + (row.incomePaid || 0), 0),
    payrollPaid: rows.reduce((sum, row) => sum + (row.payrollPaid || 0), 0),
    payrollDeductions: rows.reduce((sum, row) => sum + (row.payrollDeductions || 0), 0),
    totalPayment: rows.reduce((sum, row) => sum + (row.totalPayment || 0), 0),
    adjustmentsPaid: rows.reduce((sum, row) => sum + (row.adjustmentsPaid || 0), 0),
    adjustmentsReceived: rows.reduce((sum, row) => sum + (row.adjustmentsReceived || 0), 0),
    companyExpenses: rows.reduce((sum, row) => sum + (row.companyExpenses || 0), 0),
    expenses: rows.reduce((sum, row) => sum + (row.expenses || 0), 0),
    nonReimbursableExpenses: rows.reduce((sum, row) => sum + (row.nonReimbursableExpenses || 0), 0),
    healthInsurance: rows.reduce((sum, row) => sum + (row.healthInsurance || 0), 0),
    employerTax: rows.reduce((sum, row) => sum + (row.employerTax || 0), 0),
    net: rows.reduce((sum, row) => sum + (row.net || 0), 0),
    balance: rows.reduce((sum, row) => sum + (row.balance || 0), 0),
    balancePaid: rows.reduce((sum, row) => sum + (row.balancePaid || 0), 0),
  });

  // Bottom row: grand total for the current "Show New Hires" scope (a
  // deliberate toggle of what's even in the report, not a browsing filter),
  // regardless of the search box or any AG Grid column filter.
  const pinnedBottomRowData = useMemo(() => {
    const scopedRows = showNewHires
      ? rowData
      : rowData.filter((row) => row.employeeRecord?.status !== "NewHires");
    return scopedRows.length > 0 ? [sumCompanyRows(scopedRows, "Company Total")] : [];
  }, [rowData, showNewHires]);

  // Top row: same totals, but only over rows currently passing both the
  // search box and every AG Grid column filter.
  const { pinnedTopRowData, onModelUpdated } = useFilteredTotalsRow((rows) =>
    sumCompanyRows(rows, "Filtered Total"),
  );

  const columnDefs = useMemo(
    () => [
    {
      colId: "rowNum",
      headerName: "#",
      valueGetter: (params) => (params.node.rowPinned ? "" : params.node.rowIndex + 1),
      width: 120,
      minWidth: 120,
      maxWidth: 120,
      pinned: "left",
      lockPosition: true,
      suppressMovable: true,
      sortable: false,
      filter: false,
      cellStyle: { textAlign: "center", fontWeight: 500 },
      headerClass: "ag-center-cols",
    },
    {
      field: "employeeName",
      headerName: "Employee Name",
      minWidth: 220,
      pinned: "left",
      valueGetter: (params) => params.data?.employeeName,
      cellRenderer: (params) => {
        if (params.node.rowPinned || !params.data?.employeeRecord) return params.value;
        return (
          <Link
            to="/employeeFullDetails"
            state={{ rowData: params.data.employeeRecord, activeTab: "13" }}
          >
            {params.value}
          </Link>
        );
      },
    },
    {
      field: "net",
      headerName: "Net",
      valueFormatter: (params) => formatSignedCurrency(params.value),
      cellStyle: negativeRedCellStyle,
      valueGetter: (params) => params.data?.net,
      filterParams: { valueFormatter: (params) => formatSignedCurrency(params.value) },
    },
    {
      field: "balance",
      headerName: "Balance to Employee",
      valueFormatter: (params) => formatSignedCurrency(params.value),
      cellStyle: negativeRedCellStyle,
      valueGetter: (params) => params.data?.balance,
      filterParams: { valueFormatter: (params) => formatSignedCurrency(params.value) },
    },
    {
      field: "balancePaid",
      headerName: "Balance (Invoices Received)",
      valueFormatter: (params) => formatSignedCurrency(params.value),
      valueGetter: (params) => params.data?.balancePaid,
      filterParams: { valueFormatter: (params) => formatSignedCurrency(params.value) },
    },
    { field: "totalHours", headerName: "Invoice Hours", valueGetter: (params) => params.data?.totalHours },
    { field: "paidHours", headerName: "Invoice Cleared Hours", valueGetter: (params) => params.data?.paidHours },
    {
      field: "totalInvoiceAmount",
      headerName: "Invoice Amount",
      valueFormatter: (params) => formatSignedCurrency(params.value),
      valueGetter: (params) => params.data?.totalInvoiceAmount,
      filterParams: { valueFormatter: (params) => formatSignedCurrency(params.value) },
    },
    {
      field: "invoicesPaid",
      headerName: "Invoice Cleared",
      valueFormatter: (params) => formatSignedCurrency(params.value),
      valueGetter: (params) => params.data?.invoicesPaid,
      filterParams: { valueFormatter: (params) => formatSignedCurrency(params.value) },
    },
    {
      field: "employeePay",
      headerName: "Employee Pay",
      valueFormatter: (params) => formatSignedCurrency(params.value),
      valueGetter: (params) => params.data?.employeePay,
      filterParams: { valueFormatter: (params) => formatSignedCurrency(params.value) },
    },
    {
      field: "incomePaid",
      headerName: "Employee Pay Paid",
      valueFormatter: (params) => formatSignedCurrency(params.value),
      valueGetter: (params) => params.data?.incomePaid,
      filterParams: { valueFormatter: (params) => formatSignedCurrency(params.value) },
    },
    {
      field: "totalPayment",
      headerName: "Total Payment",
      valueFormatter: (params) => formatSignedCurrency(params.value),
      valueGetter: (params) => params.data?.totalPayment,
      filterParams: { valueFormatter: (params) => formatSignedCurrency(params.value) },
    },
    {
      field: "payrollPaid",
      headerName: "Payroll Paid",
      valueFormatter: (params) => formatSignedCurrency(params.value),
      valueGetter: (params) => params.data?.payrollPaid,
      filterParams: { valueFormatter: (params) => formatSignedCurrency(params.value) },
    },
    {
      field: "payrollDeductions",
      headerName: "Payroll Deductions (Medical)",
      valueFormatter: (params) => formatSignedCurrency(params.value),
      valueGetter: (params) => params.data?.payrollDeductions,
      filterParams: { valueFormatter: (params) => formatSignedCurrency(params.value) },
    },
    {
      field: "adjustmentsPaid",
      headerName: "Adjustments Employee Got",
      valueFormatter: (params) => formatSignedCurrency(params.value),
      valueGetter: (params) => params.data?.adjustmentsPaid,
      filterParams: { valueFormatter: (params) => formatSignedCurrency(params.value) },
    },
    {
      field: "adjustmentsReceived",
      headerName: "Adjustments Employee Paid",
      valueFormatter: (params) => formatSignedCurrency(params.value),
      valueGetter: (params) => params.data?.adjustmentsReceived,
      filterParams: { valueFormatter: (params) => formatSignedCurrency(params.value) },
    },
    {
      field: "companyExpenses",
      headerName: "Total Expenses",
      valueFormatter: (params) => formatSignedCurrency(params.value),
      valueGetter: (params) => params.data?.companyExpenses,
      filterParams: { valueFormatter: (params) => formatSignedCurrency(params.value) },
    },
    {
      field: "expenses",
      headerName: "Reimbursable Expenses (Employee Cost)",
      valueFormatter: (params) => formatSignedCurrency(params.value),
      valueGetter: (params) => params.data?.expenses,
      filterParams: { valueFormatter: (params) => formatSignedCurrency(params.value) },
    },
    {
      field: "nonReimbursableExpenses",
      headerName: "Non-Reimbursable Expenses (Company Cost)",
      valueFormatter: (params) => formatSignedCurrency(params.value),
      valueGetter: (params) => params.data?.nonReimbursableExpenses,
      filterParams: { valueFormatter: (params) => formatSignedCurrency(params.value) },
    },
    {
      field: "healthInsurance",
      headerName: "Health Insurance",
      valueFormatter: (params) => formatSignedCurrency(params.value),
      valueGetter: (params) => params.data?.healthInsurance,
      filterParams: { valueFormatter: (params) => formatSignedCurrency(params.value) },
    },
    {
      field: "employerTax",
      headerName: "Employer Tax",
      valueFormatter: (params) => formatSignedCurrency(params.value),
      valueGetter: (params) => params.data?.employerTax,
      filterParams: { valueFormatter: (params) => formatSignedCurrency(params.value) },
    },
    ],
    [],
  );

  // sizeColumnsForHeader returns a brand-new array/objects every call; memoize
  // it so AG Grid doesn't see a new columnDefs reference (and reset each
  // column's applied filter) on every re-render — including the one
  // setPinnedTopRowData triggers on every filter change via onModelUpdated.
  const sizedColumnDefs = useMemo(() => sizeColumnsForHeader(columnDefs), [columnDefs]);

  return (
    <div style={{ height: "100%", display: "flex", flexDirection: "column", overflow: "hidden" }}>
      <div className="ag-theme-alpine project-List-grid">
        <GridToolbar className="workforce-search-container">
          <Button
            type="default"
            icon={<ReloadOutlined />}
            onClick={fetchData}
            loading={loading}
            style={{ marginRight: "10px" }}
          >
            Refresh
          </Button>
          <input
            type="text"
            placeholder="Search..."
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
          />
          <Button
            type="default"
            icon={<FileExcelOutlined />}
            onClick={onBtnExportDataAsExcel}
            style={{ marginLeft: "10px" }}
          >
            Export to Excel
          </Button>
          <Checkbox
            checked={showNewHires}
            onChange={(e) => setShowNewHires(e.target.checked)}
            style={{ marginLeft: "10px" }}
          >
            Show New Hires
          </Checkbox>
        </GridToolbar>
        <div className="project-grid-wrapper">
          <AgGridReact
            getContextMenuItems={getCellCopyContextMenuItems}
            enableCellTextSelection={true}
            ensureDomOrder={true}
            ref={gridRef}
            onGridReady={(params) => {
              gridRef.current = params.api;
            }}
            onSortChanged={(params) => params.api.refreshCells({ force: true })}
            onFilterChanged={(params) => params.api.refreshCells({ force: true })}
            onModelUpdated={onModelUpdated}
            onFirstDataRendered={(params) => {
              try {
                params.api.autoSizeAllColumns();
              } catch (e) {}
            }}
            autoSizeStrategy={{ type: "fitCellContents" }}
            rowHeight={48}
            rowData={filterData()}
            columnDefs={sizedColumnDefs}
            pinnedTopRowData={pinnedTopRowData}
            pinnedBottomRowData={pinnedBottomRowData}
            getRowStyle={(params) =>
              params.node.rowPinned ? { backgroundColor: "#d3f4ff", fontWeight: "bold" } : null
            }
            defaultColDef={{
              minWidth: 100,
              resizable: true,
              filter: "agSetColumnFilter",
              sortable: true,
              headerClass: "ag-header-cell",
              cellClassRules: {
                darkGreyBackground: (params) =>
                  params.node?.rowIndex !== undefined && params.node.rowIndex % 2 === 1,
              },
            }}
            domLayout="normal"
            enableBrowserTooltips={true}
            popupParent={document.body}
            animateRows={true}
            pagination={true}
            paginationPageSize={100}
            paginationPageSizeSelector={[20, 50, 100]}
          />
        </div>
      </div>
    </div>
  );
}
