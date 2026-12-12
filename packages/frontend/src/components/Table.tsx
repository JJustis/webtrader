import { Children, ReactNode } from "react";

export function DataTable({ columns, empty, children }: { columns: string[]; empty: string; children: ReactNode }) {
  return (
    <div className="scroll">
      <table className="data">
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c}>{c}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {Children.count(children) > 0 ? (
            children
          ) : (
            <tr>
              <td className="empty" colSpan={columns.length}>
                {empty}
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

export function Row({ children }: { children: ReactNode }) {
  return <tr>{children}</tr>;
}

export function Cell({ children, color }: { children: ReactNode; color?: string }) {
  return <td style={color ? { color } : undefined}>{children}</td>;
}
