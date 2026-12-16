use std::{
    collections::{BTreeMap, BTreeSet},
    time::Instant,
};

use super::{mi, ActiveDebug, DebugError, DebugFrameVariables, DebugVariable, Debugger, Result};

pub(super) const MAX_CHILDREN: usize = 100;
const MAX_LOCALS: usize = 128;
// A nested graph can need one handle per row, edge and continuation.
const MAX_REFERENCES: usize = 65_536;

#[derive(Clone, PartialEq, Eq, PartialOrd, Ord)]
enum VariableTarget {
    Page {
        frame: u32,
        source: ChildSource,
    },
    Expression {
        frame: u32,
        expression: String,
        vector: Option<VectorKind>,
    },
    Child {
        frame: u32,
        name: String,
        vector: Option<VectorKind>,
        dynamic: bool,
    },
}

impl VariableTarget {
    fn frame(&self) -> u32 {
        match self {
            Self::Page { frame, .. }
            | Self::Expression { frame, .. }
            | Self::Child { frame, .. } => *frame,
        }
    }
}

#[derive(Clone, PartialEq, Eq, PartialOrd, Ord)]
enum ChildSource {
    Locals {
        offset: usize,
    },
    Globals {
        offset: usize,
    },
    // GDB groups fields by access level. A page can end inside a group.
    Object {
        name: String,
        offset: usize,
        member: usize,
    },
    Vector(VectorPage),
}

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum VectorKind {
    Elements,
    PackedBools,
}

#[derive(Clone, PartialEq, Eq, PartialOrd, Ord)]
struct VectorPage {
    start: String,
    length: usize,
    offset: usize,
    items_per_word: usize,
}

#[derive(Default)]
pub(super) struct VariableTable {
    last_id: u32,
    ids: BTreeMap<VariableTarget, u32>,
    targets: BTreeMap<u32, VariableTarget>,
    resolved: BTreeMap<u32, ChildSource>,
    roots: BTreeSet<String>,
}

impl VariableTable {
    fn register(&mut self, target: VariableTarget) -> Result<u32> {
        if let Some(id) = self.ids.get(&target) {
            return Ok(*id);
        }
        if self.targets.len() >= MAX_REFERENCES {
            return Err(DebugError::invalid(
                "Too many variable references at this pause.",
            ));
        }
        self.last_id = self.last_id.checked_add(1).ok_or_else(|| {
            DebugError::invalid("The debugger has run out of variable references.")
        })?;
        self.ids.insert(target.clone(), self.last_id);
        self.targets.insert(self.last_id, target);
        Ok(self.last_id)
    }

    fn continuation(&mut self, frame: u32, source: ChildSource) -> Result<DebugVariable> {
        let id = self.register(VariableTarget::Page { frame, source })?;
        Ok(DebugVariable::continuation(id))
    }
}

impl Debugger {
    pub(super) fn clear_variables(
        &mut self,
        deadline: Instant,
        active: &ActiveDebug,
    ) -> Result<()> {
        let table = &mut self.variables;
        table.ids.clear();
        table.targets.clear();
        table.resolved.clear();
        for root in std::mem::take(&mut self.variables.roots) {
            self.exchange(
                &format!("-var-delete {}", mi::argument(&root)),
                deadline,
                active,
            )?;
        }
        Ok(())
    }

    pub(super) fn variables(
        &mut self,
        frame: u32,
        deadline: Instant,
        active: &ActiveDebug,
    ) -> Result<DebugFrameVariables> {
        let variables = self.in_frame(frame, deadline, active, |debugger| {
            debugger.local_variables(frame, 0, deadline, active)
        })?;
        Ok(DebugFrameVariables {
            variables,
            inline_values: None,
            globals_reference: Some(self.variables.register(VariableTarget::Page {
                frame,
                source: ChildSource::Globals { offset: 0 },
            })?),
        })
    }

    fn local_variables(
        &mut self,
        frame: u32,
        offset: usize,
        deadline: Instant,
        active: &ActiveDebug,
    ) -> Result<Vec<DebugVariable>> {
        // MI cannot range -stack-list-variables. For large frames request only
        // simple previews, then evaluate aggregates on the requested page.
        let types = self.command("-stack-list-variables --simple-values", deadline, active)?;
        let count = types.list("variables").count();
        let all = if count <= MAX_LOCALS {
            Some(self.command("-stack-list-variables --all-values", deadline, active)?)
        } else {
            None
        };
        let mut values = all.iter().flat_map(|reply| reply.list("variables"));
        let mut rows = Vec::new();
        for typed in types.list("variables").skip(offset).take(MAX_LOCALS) {
            let name = typed
                .string("name")
                .ok_or_else(|| DebugError::invalid("The local variable's name is unavailable."))?;
            let kind = typed.string("type").unwrap_or_default();
            let evaluated;
            let value = match values.next().unwrap_or(typed).string("value") {
                Some(value) => value,
                None if all.is_none() => {
                    evaluated = self.exchange(
                        &format!("-data-evaluate-expression {}", mi::argument(name)),
                        deadline,
                        active,
                    )?;
                    evaluated.values.string("value").unwrap_or("…")
                }
                None => "…",
            };
            rows.push(self.expression_variable(frame, name, name, kind, value)?);
        }
        let offset = offset + rows.len();
        if offset < count {
            rows.push(
                self.variables
                    .continuation(frame, ChildSource::Locals { offset })?,
            );
        }
        Ok(rows)
    }

    pub(super) fn expression_variable(
        &mut self,
        frame: u32,
        name: &str,
        expression: &str,
        kind: &str,
        value: &str,
    ) -> Result<DebugVariable> {
        let storage = if value.starts_with("{<std::_Vector_base") {
            Some(VectorKind::Elements)
        } else if value.starts_with("{<std::_Bvector_base") {
            Some(VectorKind::PackedBools)
        } else {
            None
        };
        let reference = if expandable(kind, value) {
            Some(self.variables.register(VariableTarget::Expression {
                frame,
                expression: expression.into(),
                vector: storage.or_else(|| vector_kind(kind)),
            })?)
        } else {
            None
        };
        let value = if storage.is_some() { "{…}" } else { value };
        Ok(variable(name, value, kind, reference))
    }

    pub(super) fn variable_children(
        &mut self,
        reference: u32,
        deadline: Instant,
        active: &ActiveDebug,
    ) -> Result<Vec<DebugVariable>> {
        let target = self
            .variables
            .targets
            .get(&reference)
            .cloned()
            .ok_or_else(|| {
                DebugError::invalid("The requested variable is unavailable at this pause.")
            })?;
        let frame = target.frame();
        self.in_frame(frame, deadline, active, |debugger| {
            let source = debugger.resolve_variable(reference, &target, deadline, active)?;
            match source {
                ChildSource::Locals { offset } => {
                    debugger.local_variables(frame, offset, deadline, active)
                }
                ChildSource::Globals { offset } => {
                    let (mut rows, more) =
                        debugger.global_variables(frame, offset, deadline, active)?;
                    if more {
                        rows.push(debugger.variables.continuation(
                            frame,
                            ChildSource::Globals {
                                offset: offset + MAX_CHILDREN,
                            },
                        )?);
                    }
                    Ok(rows)
                }
                ChildSource::Object {
                    name,
                    offset,
                    member,
                } => debugger.list_children(frame, name, offset, member, deadline, active),
                ChildSource::Vector(page) => {
                    debugger.vector_children(reference, frame, page, deadline, active)
                }
            }
        })
    }

    fn resolve_variable(
        &mut self,
        reference: u32,
        target: &VariableTarget,
        deadline: Instant,
        active: &ActiveDebug,
    ) -> Result<ChildSource> {
        if let Some(source) = self.variables.resolved.get(&reference) {
            return Ok(source.clone());
        }
        let (name, vector_expression) = match target {
            VariableTarget::Page { source, .. } => return Ok(source.clone()),
            VariableTarget::Expression {
                expression, vector, ..
            } => {
                let name = format!("oi{reference}");
                let created = self.create_object(&name, expression, deadline, active)?;
                let expression = vector
                    .filter(|_| created.number("dynamic") != Some(1))
                    .map(|kind| (expression.clone(), kind));
                (name, expression)
            }
            VariableTarget::Child {
                name,
                vector,
                dynamic,
                ..
            } => {
                let expression = if let Some(kind) = vector.filter(|_| !dynamic) {
                    let reply = self.exchange(
                        &format!("-var-info-path-expression {}", mi::argument(name)),
                        deadline,
                        active,
                    )?;
                    reply
                        .values
                        .string("path_expr")
                        .map(|path| (path.to_owned(), kind))
                } else {
                    None
                };
                (name.clone(), expression)
            }
        };
        let vector = match vector_expression {
            Some((expression, kind)) => self.vector_source(&expression, kind, deadline, active)?,
            None => None,
        };
        let source = vector.unwrap_or(ChildSource::Object {
            name,
            offset: 0,
            member: 0,
        });
        self.variables.resolved.insert(reference, source.clone());
        Ok(source)
    }

    fn evaluate_size(
        &mut self,
        expression: &str,
        deadline: Instant,
        active: &ActiveDebug,
    ) -> Result<Option<usize>> {
        let reply = self.exchange(
            &format!("-data-evaluate-expression {}", mi::argument(expression)),
            deadline,
            active,
        )?;
        Ok(reply
            .values
            .string("value")
            .and_then(|value| value.parse().ok()))
    }

    // GDB without libstdc++ xmethods cannot call operator[] or size() with inferior
    // calls disabled. Use the same bounded storage view as the variable tree.
    pub(super) fn vector_watch(
        &mut self,
        frame: u32,
        expression: &str,
        deadline: Instant,
        active: &ActiveDebug,
    ) -> Result<Option<String>> {
        let Some(split) = expression.find(['[', '.']) else {
            return Ok(None);
        };
        let name = expression[..split].trim();
        if name.is_empty() || !name.chars().all(|c| c.is_alphanumeric() || c == '_') {
            return Ok(None);
        }
        let suffix = &expression[split..];
        if !suffix.starts_with('[') && !suffix.starts_with(".size()") {
            return Ok(None);
        }
        let kind = self
            .variables
            .targets
            .values()
            .find_map(|target| match target {
                VariableTarget::Expression {
                    expression,
                    vector,
                    frame: owner,
                } if *owner == frame && expression == name => *vector,
                _ => None,
            })
            .unwrap_or(VectorKind::Elements);
        let Some(ChildSource::Vector(page)) = self.vector_source(name, kind, deadline, active)?
        else {
            return Ok(None);
        };
        if let Some(rest) = suffix.strip_prefix(".size()") {
            return Ok(Some(format!("{}{rest}", page.length)));
        }
        let Some((index, rest)) = suffix[1..].split_once(']') else {
            return Ok(None);
        };
        let Some(i) = self.evaluate_size(index, deadline, active)? else {
            return Ok(None);
        };
        if i >= page.length {
            return Ok(None);
        }
        let width = page.items_per_word;
        let start = page.start;
        Ok(Some(if width == 1 {
            format!("{start}[{i}]{rest}")
        } else {
            format!(
                "(bool)(({start}[{}] >> {}) & 1){rest}",
                i / width,
                i % width
            )
        }))
    }

    fn vector_source(
        &mut self,
        expression: &str,
        kind: VectorKind,
        deadline: Instant,
        active: &ActiveDebug,
    ) -> Result<Option<ChildSource>> {
        // Old GDB builds may lack libstdc++'s pretty-printer. Read the vector's
        // contiguous elements through an artificial array without executing draft code.
        let storage = format!("({expression})._M_impl");
        let start = format!("{storage}._M_start");
        let finish = format!("{storage}._M_finish");
        let (start, length, items_per_word) = match kind {
            VectorKind::Elements => (start.clone(), format!("{finish} - {start}"), 1),
            VectorKind::PackedBools => {
                // libstdc++ starts on a word boundary and records the tail in
                // bits. Ask GDB for the target's word size, not the host's.
                let start = format!("{start}._M_p");
                let width = format!("8 * sizeof(*{start})");
                let Some(bits @ (32 | 64)) = self.evaluate_size(&width, deadline, active)? else {
                    return Ok(None);
                };
                let length = format!("({finish}._M_p - {start}) * {bits} + {finish}._M_offset");
                (start, length, bits)
            }
        };
        let Some(length) = self.evaluate_size(&length, deadline, active)? else {
            return Ok(None);
        };
        Ok(Some(ChildSource::Vector(VectorPage {
            start,
            length,
            offset: 0,
            items_per_word,
        })))
    }

    fn vector_children(
        &mut self,
        reference: u32,
        frame: u32,
        mut page: VectorPage,
        deadline: Instant,
        active: &ActiveDebug,
    ) -> Result<Vec<DebugVariable>> {
        let count = (page.length - page.offset).min(MAX_CHILDREN);
        if count == 0 {
            return Ok(Vec::new());
        }
        // Each artificial array starts at zero. Keep its varobj alive for
        // nested expansion and use the absolute index only for display.
        let width = page.items_per_word;
        let first = page.offset / width;
        let words = (page.offset % width + count).div_ceil(width);
        let name = format!("oivector{reference}");
        if !self.variables.roots.contains(&name) {
            let array = format!("(*({} + {first}))@{words}", page.start);
            self.create_object(&name, &array, deadline, active)?;
        }
        let reply = self.query_children(&name, 0, words, deadline, active)?;
        if reply.list("children").count() != words {
            return Err(DebugError::invalid("The vector page is incomplete."));
        }
        let mut rows = Vec::with_capacity(count + 1);
        for (index, child) in reply.list("children").enumerate() {
            if width == 1 {
                let mut row = self.child_variable(child, frame)?;
                row.name = format!("[{}]", page.offset + index);
                rows.push(row);
            } else {
                let word = child
                    .string("value")
                    .and_then(|s| s.parse::<u64>().ok())
                    .ok_or_else(|| {
                        DebugError::invalid("The packed boolean data is unavailable.")
                    })?;
                let base = (first + index) * width;
                for i in base.max(page.offset)..(base + width).min(page.offset + count) {
                    let value = if word & (1 << (i - base)) != 0 {
                        "true"
                    } else {
                        "false"
                    };
                    rows.push(variable(&format!("[{i}]"), value, "bool", None));
                }
            }
        }
        page.offset += count;
        if page.offset < page.length {
            rows.push(
                self.variables
                    .continuation(frame, ChildSource::Vector(page))?,
            );
        }
        Ok(rows)
    }

    fn create_object(
        &mut self,
        name: &str,
        expression: &str,
        deadline: Instant,
        active: &ActiveDebug,
    ) -> Result<mi::Value> {
        let reply = self.exchange(
            &format!("-var-create {name} * {}", mi::argument(expression)),
            deadline,
            active,
        )?;
        if reply.class != "done" {
            return Err(DebugError::invalid(
                "The variable's contents are unavailable.",
            ));
        }
        self.variables.roots.insert(name.into());
        Ok(reply.values)
    }

    fn list_children(
        &mut self,
        frame: u32,
        name: String,
        mut offset: usize,
        mut member: usize,
        deadline: Instant,
        active: &ActiveDebug,
    ) -> Result<Vec<DebugVariable>> {
        let reply = self.query_children(&name, offset, MAX_CHILDREN, deadline, active)?;
        let mut more = reply.number("has_more") == Some(1);
        let mut rows = Vec::new();
        for child in reply.list("children") {
            if rows.len() == MAX_CHILDREN {
                more = true;
                break;
            }
            if child.string("type").is_none()
                && matches!(
                    child.string("exp"),
                    Some("public" | "protected" | "private")
                )
            {
                let group = child.string("name").ok_or_else(|| {
                    DebugError::invalid("The variable's member group is unavailable.")
                })?;
                let remaining = MAX_CHILDREN - rows.len();
                let members = self.query_children(group, member, remaining, deadline, active)?;
                for field in members.list("children").take(remaining) {
                    rows.push(self.child_variable(field, frame)?);
                    member += 1;
                }
                if members.number("has_more") == Some(1)
                    || members.list("children").count() > remaining
                {
                    more = true;
                    break;
                }
            } else {
                rows.push(self.child_variable(child, frame)?);
            }
            offset += 1;
            member = 0;
        }
        if more {
            rows.push(self.variables.continuation(
                frame,
                ChildSource::Object {
                    name,
                    offset,
                    member,
                },
            )?);
        }
        Ok(rows)
    }

    fn query_children(
        &mut self,
        name: &str,
        offset: usize,
        limit: usize,
        deadline: Instant,
        active: &ActiveDebug,
    ) -> Result<mi::Value> {
        // The upper bound is exclusive. One extra result also detects more
        // data on GDB builds that omit has_more from their MI response.
        let end = offset + limit + 1;
        let reply = self.exchange(
            &format!(
                "-var-list-children --all-values {} {offset} {end}",
                mi::argument(name)
            ),
            deadline,
            active,
        )?;
        let count = reply.values.list("children").count();
        if reply.class != "done"
            || count > limit + 1
            || (count == 0 && reply.values.number("has_more") == Some(1))
        {
            return Err(DebugError::invalid(
                "The variable's children are unavailable.",
            ));
        }
        Ok(reply.values)
    }

    fn child_variable(&mut self, child: &mi::Value, frame: u32) -> Result<DebugVariable> {
        let name = child
            .string("exp")
            .ok_or_else(|| DebugError::invalid("The child variable's name is unavailable."))?;
        let kind = child.string("type").unwrap_or_default();
        let value = child.string("value").unwrap_or("…");
        let dynamic = child.number("dynamic") == Some(1);
        let expandable = dynamic
            || child.number("numchild").is_some_and(|count| count > 0)
            || child.number("has_more") == Some(1);
        let reference = if expandable {
            let name = child.string("name").ok_or_else(|| {
                DebugError::invalid("The child variable's reference is unavailable.")
            })?;
            Some(self.variables.register(VariableTarget::Child {
                frame,
                name: name.into(),
                vector: vector_kind(kind),
                dynamic,
            })?)
        } else {
            None
        };
        let name = match name.parse::<u32>() {
            Ok(index) => format!("[{index}]"),
            Err(_) => name.into(),
        };
        Ok(variable(&name, value, kind, reference))
    }
}

fn variable(name: &str, value: &str, kind: &str, reference: Option<u32>) -> DebugVariable {
    DebugVariable {
        name: name.chars().take(160).collect(),
        value: value.chars().take(1024).collect(),
        r#type: kind.chars().take(160).collect(),
        length: None,
        reference,
        attributes_reference: None,
        next_reference: None,
        group: None,
        previous: None,
    }
}

fn expandable(kind: &str, value: &str) -> bool {
    let kind = kind
        .trim_start_matches("const ")
        .trim_end_matches([' ', '&']);
    let value = value.trim_start();
    kind.ends_with(']')
        || value.starts_with('{')
        || (value.starts_with('@') && value.contains(": {"))
        || [
            "vector",
            "array",
            "deque",
            "stack",
            "queue",
            "list",
            "forward_list",
            "map",
            "unordered_map",
            "multimap",
            "unordered_multimap",
            "set",
            "unordered_set",
            "multiset",
            "unordered_multiset",
            "pair",
            "tuple",
            "optional",
        ]
        .iter()
        .any(|container| {
            kind.strip_prefix("std::")
                .and_then(|kind| kind.strip_prefix(container))
                .is_some_and(|parameters| parameters.starts_with('<'))
        })
}

fn vector_kind(kind: &str) -> Option<VectorKind> {
    let args = kind
        .trim_start_matches("const ")
        .strip_prefix("std::vector<")?;
    Some(if args.starts_with("bool,") || args.starts_with("bool>") {
        VectorKind::PackedBools
    } else {
        VectorKind::Elements
    })
}
