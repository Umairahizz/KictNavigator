function dijkstra(graph, start, end) {
  if (!graph[start] || !graph[end]) {
    return [];
  }

  const distances = {};
  const previous = {};
  const visited = new Set();

  for (const node in graph) {
    distances[node] = Infinity;
    previous[node] = null;
  }

  distances[start] = 0;

  while (true) {
    let closestNode = null;
    let shortestDistance = Infinity;

    for (const node in distances) {
      if (!visited.has(node) && distances[node] < shortestDistance) {
        shortestDistance = distances[node];
        closestNode = node;
      }
    }

    if (!closestNode) break;
    if (closestNode === end) break;

    visited.add(closestNode);

    const neighbors = graph[closestNode] || {};

    for (const neighbor in neighbors) {
      const newDistance = distances[closestNode] + neighbors[neighbor];

      if (newDistance < distances[neighbor]) {
        distances[neighbor] = newDistance;
        previous[neighbor] = closestNode;
      }
    }
  }

  if (distances[end] === Infinity) {
    return [];
  }

  const path = [];
  let current = end;

  while (current) {
    path.unshift(current);
    current = previous[current];
  }

  return path;
}

module.exports = dijkstra;