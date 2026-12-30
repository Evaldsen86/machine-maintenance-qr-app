import PayrollManager from '@/components/payroll/PayrollManager';

const Payroll = () => (
  <main className="page-container space-y-6">
    <h1 className="text-3xl font-bold tracking-tight">Løn</h1>
    <PayrollManager timeEntries={[]} />
  </main>
);

export default Payroll;
