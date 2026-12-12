import {
  DepartmentManagement,
  DepartmentManagementGuard,
} from "../features/departments/DepartmentsManager";
import { NotFoundPage } from "./NotFoundPage";

export function DepartmentsPage() {
  return (
    <DepartmentManagementGuard fallback={<NotFoundPage />}>
      {(access) => (
        <section className="mx-auto max-w-5xl">
          <h1 className="mb-4 text-2xl font-bold">部署管理</h1>
          <DepartmentManagement {...access} />
        </section>
      )}
    </DepartmentManagementGuard>
  );
}
