import { useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { DEPARTMENT_CREATED_STATE } from "../features/departments/DepartmentCreateForm";
import { DepartmentsManager } from "../features/departments/DepartmentsManager";

function isDepartmentCreatedState(
  state: unknown,
): state is typeof DEPARTMENT_CREATED_STATE {
  return (
    typeof state === "object" &&
    state !== null &&
    "departmentCreated" in state &&
    state.departmentCreated === DEPARTMENT_CREATED_STATE.departmentCreated
  );
}

export function DepartmentsPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const [createdNotice] = useState(() =>
    isDepartmentCreatedState(location.state),
  );
  useEffect(() => {
    if (isDepartmentCreatedState(location.state)) {
      void navigate(location.pathname, { replace: true });
    }
  }, [location.pathname, location.state, navigate]);

  return (
    <section className="mx-auto max-w-5xl">
      <h1 className="mb-4 text-2xl font-bold">部署管理</h1>
      <DepartmentsManager createdNotice={createdNotice} />
    </section>
  );
}
