import type { ReactNode } from 'react';
import {
  Table,
  TableCell,
  TableHeader,
  TableHeaderCell,
  TableRow
} from '../../../../components/ui';

export interface DataRow {
  id: string;
  cells: ReadonlyArray<ReactNode>;
}

/** One table for every list screen: head names, rows of ready cells. */
export function DataTable({
  label,
  columns,
  head,
  rows
}: {
  label: string;
  columns: string;
  head: ReadonlyArray<string>;
  rows: ReadonlyArray<DataRow>;
}) {
  return (
    <Table columns={columns} label={label} size="md">
      <TableHeader>
        {head.map(name => (
          <TableHeaderCell key={name}>{name}</TableHeaderCell>
        ))}
      </TableHeader>
      {rows.map(row => (
        <TableRow key={row.id} interactive>
          {row.cells.map((cell, index) => (
            <TableCell key={index}>{cell}</TableCell>
          ))}
        </TableRow>
      ))}
    </Table>
  );
}

/** The scrolling body under a page bar. */
export function PageBody({ children }: { children: ReactNode }) {
  return <div className="np-page-body">{children}</div>;
}
