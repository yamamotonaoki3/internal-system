import { DepartmentCreateForm } from "../features/departments/DepartmentCreateForm";
import { DepartmentManagementGuard } from "../features/departments/DepartmentsManager";
import { NotFoundPage } from "./NotFoundPage";

export function DepartmentCreatePage() {
  return (
    <DepartmentManagementGuard fallback={<NotFoundPage />}>
      {({ onForbidden, signal }) => (
        <section className="mx-auto max-w-xl rounded-lg bg-surface p-4 md:p-6">
          <h1 className="mb-4 text-2xl font-bold">部署作成</h1>
          <DepartmentCreateForm onForbidden={onForbidden} signal={signal} />
        </section>
      )}
    </DepartmentManagementGuard>
  );
}
