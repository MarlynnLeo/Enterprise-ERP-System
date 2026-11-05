/** Number an existing BOM tree in its current display order. */
export function assignBomWbs(nodes, prefix = '') {
  nodes.forEach((node, index) => {
    const current = prefix ? `${prefix}.${index + 1}` : `${index + 1}`;
    node.wbs = current;
    if (node.children?.length) assignBomWbs(node.children, current);
  });
}
