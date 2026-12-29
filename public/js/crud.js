// Generic list page with search, filters and a create/edit modal.
import { api, qs } from './api.js';
import { btn, dataTable, fill, formModal, h, pageHeader, searchBox, selectFilter, toast } from './ui.js';

/**
 * cfg: { title, subtitle, resource, singular, columns, fields (array | row => array), filters: [{ key, label, options }],
 *        canCreate(), canEdit(), canDelete(), onRow(row, ctx), extraActions(row, ctx), headerActions(ctx),
 *        defaults(), toPayload(data, row), foot(rows), empty, summary(rows) }
 */
export function resourcePage(cfg) {
  return async (root, params, query) => {
    const filters = { q: query.q || '' };
    for (const f of cfg.filters || []) filters[f.key] = query[f.key] ?? f.default ?? '';
    const body = h('div');
    const summary = h('div');

    const ctx = {
      filters,
      async load() {
        const rows = await api.get(`/api/${cfg.resource}${qs(filters)}`);
        fill(summary, cfg.summary?.(rows));
        body.replaceChildren(dataTable({
          columns: cfg.columns,
          rows,
          onRow: row => (cfg.onRow ? cfg.onRow(row, ctx) : ctx.edit(row)),
          empty: filters.q || Object.values(filters).some(Boolean) ? 'No matches. Try a different search or filter.' : cfg.empty || `No ${cfg.title.toLowerCase()} yet.`,
          emptyActions: canCreate && !Object.values(filters).some(Boolean) ? [btn(`Add ${cfg.singular}`, () => ctx.edit(null), { kind: 'primary', iconName: 'plus' })] : [],
          foot: cfg.foot?.(rows),
        }));
      },
      async edit(row) {
        const editable = row ? cfg.canEdit?.(row) ?? true : true;
        await formModal({
          title: row ? (editable ? `Edit ${cfg.singular}` : cfg.singular.replace(/^./, c => c.toUpperCase())) : `New ${cfg.singular}`,
          fields: typeof cfg.fields === 'function' ? cfg.fields(row) : cfg.fields,
          values: row || cfg.defaults?.() || {},
          readOnly: !editable,
          onSubmit: async data => {
            const payload = cfg.toPayload ? cfg.toPayload(data, row) : data;
            if (row) await api.put(`/api/${cfg.resource}/${row.id}`, payload);
            else await api.post(`/api/${cfg.resource}`, payload);
            toast(row ? 'Changes saved' : `${cfg.singular.replace(/^./, c => c.toUpperCase())} added`);
            ctx.load();
          },
          onDelete: row && (cfg.canDelete?.(row) ?? false) ? async () => {
            await api.del(`/api/${cfg.resource}/${row.id}`);
            toast('Deleted');
            ctx.load();
          } : null,
          extra: row && cfg.extraActions ? cfg.extraActions(row, ctx) : [],
          size: cfg.modalSize,
        });
      },
    };

    const canCreate = cfg.canCreate?.() ?? true;
    const toolbar = h('div', { class: 'toolbar' },
      searchBox(filters.q, v => { filters.q = v; ctx.load(); }, `Search ${cfg.title.toLowerCase()}…`),
      (cfg.filters || []).map(f => selectFilter(f.label, f.options, filters[f.key], v => { filters[f.key] = v; ctx.load(); })));

    root.append(
      pageHeader(cfg.title, cfg.subtitle, [
        ...(cfg.headerActions?.(ctx) || []),
        canCreate ? btn(`New ${cfg.singular}`, () => ctx.edit(null), { kind: 'primary', iconName: 'plus' }) : null,
      ]),
      toolbar,
      summary,
      body,
    );
    await ctx.load();
  };
}
