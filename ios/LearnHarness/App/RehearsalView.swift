import SwiftUI

struct RehearsalView: View {
    let goal: StudyGoal
    let address: String
    @State private var rehearsal: Rehearsal?
    @State private var answers: [String: String] = [:]
    @State private var withProblems = false
    @State private var operation: Task<Void, Never>?
    @State private var loading = false
    @State private var retrySubmit = false
    @State private var error: String?

    var body: some View {
        List {
            Section {
                if let result = rehearsal?.result {
                    LabeledContent("Your score", value: result.score.formatted(.percent.precision(.fractionLength(0...1))))
                    Text(result.score >= Rehearsal.target ? "Target met" : "Below target")
                        .foregroundStyle(result.score >= Rehearsal.target ? Color.green : Color.secondary)
                }
                LabeledContent("Target", value: Rehearsal.target.formatted(.percent))
            }
            if let error {
                Section { RequestErrorView(message: error) { request(submit: retrySubmit) } }
            }
            if let rehearsal {
                ForEach(Array(rehearsal.items.enumerated()), id: \.element.id) { index, item in
                    Section("Question \(index + 1)") { question(item, result: rehearsal.result) }
                }
                if rehearsal.result == nil {
                    Section {
                        Button("Submit rehearsal") { request(submit: true) }
                            .disabled(loading || !rehearsal.isComplete(answers))
                    }
                }
            } else {
                Section {
                    if goal.supportsWorkedProblems {
                        Toggle("Include 3 worked problems", isOn: $withProblems)
                            .disabled(loading)
                    }
                    Button("Start or resume rehearsal") { request(submit: false) }
                        .disabled(loading)
                }
            }
            if loading {
                Section { ProgressView(retrySubmit ? "Grading rehearsal…" : "Preparing rehearsal…") }
            }
        }
        .navigationTitle("Exam Rehearsal")
        .navigationBarTitleDisplayMode(.inline)
        .onDisappear { operation?.cancel() }
    }

    @ViewBuilder
    private func question(_ item: Rehearsal.Item, result: Rehearsal.Result?) -> some View {
        Text(item.question)
        if let choices = item.choices {
            ForEach(choices.indices, id: \.self) { index in
                let selected = answers[item.id] == String(index)
                Button {
                    answers[item.id] = String(index)
                } label: {
                    Label(choices[index], systemImage: selected ? "largecircle.fill.circle" : "circle")
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(selected ? .isSelected : [])
                .disabled(loading || result != nil)
            }
        } else {
            TextField("Show your work", text: Binding(
                get: { answers[item.id] ?? "" },
                set: { answers[item.id] = $0 }
            ), axis: .vertical)
            .lineLimit(3...8)
            .disabled(loading || result != nil)
        }
        if let verdict = result?.verdicts.first(where: { $0.itemId == item.id }) {
            Label(verdict.correct ? "Correct" : "Incorrect",
                  systemImage: verdict.correct ? "checkmark.circle" : "xmark.circle")
            Text(verdict.solution)
                .foregroundStyle(.secondary)
        }
    }

    private func request(submit: Bool) {
        guard !loading else { return }
        error = nil
        retrySubmit = submit
        loading = true
        operation = Task { @MainActor in
            defer { loading = false }
            do {
                let api = try LearnHarnessAPI(address: address)
                let response: Rehearsal
                if submit, let rehearsal {
                    response = try await api.submitRehearsal(goalID: goal.id, id: rehearsal.id, answers: answers)
                } else {
                    response = try await api.startRehearsal(goalID: goal.id, withProblems: withProblems)
                }
                if response.id != rehearsal?.id { answers = [:] }
                rehearsal = response
            } catch is CancellationError {
            } catch {
                self.error = error.localizedDescription
            }
        }
    }
}
