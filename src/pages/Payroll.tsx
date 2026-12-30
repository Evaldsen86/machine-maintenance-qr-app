import PayrollManager from '@/components/payroll/PayrollManager';

const Payroll = () => (
  <main className="page-container min-w-0 space-y-6">
    <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">Løn</h1>
    <PayrollManager timeEntries={[]} />
  </main>
);

export default Payroll;
