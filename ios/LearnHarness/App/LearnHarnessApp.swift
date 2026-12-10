import SwiftUI

@main
struct LearnHarnessApp: App {
    var body: some Scene {
        WindowGroup {
            TodayView()
        }
    }
}

struct RequestErrorView: View {
    let message: String
    let retry: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Label(message, systemImage: "exclamationmark.circle")
                .foregroundStyle(.secondary)
            Button("Retry", action: retry)
                .buttonStyle(.bordered)
        }
        .accessibilityElement(children: .contain)
    }
}

struct TodayView: View {
    @AppStorage("tailnetAddress") private var address = ""
    @State private var today: Today?
    @State private var activeChat: StudyLaunch?
    @State private var showsSettings = false
    @State private var loading = false
    @State private var error: String?
    @State private var requestGeneration = 0

    var body: some View {
        NavigationStack {
            Group {
                if address.isEmpty {
                    ContentUnavailableView {
                        Label("Connect your Mac", systemImage: "desktopcomputer")
                    } description: {
                        Text("Enter the Mac’s Tailscale HTTPS address to load your study blocks.")
                    } actions: {
                        Button("Settings") { showsSettings = true }
                            .buttonStyle(.borderedProminent)
                    }
                } else {
                    schedule
                }
            }
            .navigationTitle("Today")
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Settings", systemImage: "gearshape") { showsSettings = true }
                }
            }
            .navigationDestination(item: $activeChat) { launch in
                ChatView(launch: launch, address: address) {
                    activeChat = nil
                }
            }
        }
        .sheet(isPresented: $showsSettings) { SettingsView(address: $address) }
        .task(id: address) {
            today = nil
            error = nil
            if !address.isEmpty { await load() }
        }
        .onChange(of: activeChat) { _, chat in
            if chat == nil { Task { await load() } }
        }
    }

    private var schedule: some View {
        List {
            if let error {
                Section { RequestErrorView(message: error) { Task { await load() } } }
            }
            if let today {
                Section(today.queue.localDate) {
                    if today.queue.upcoming.isEmpty && today.queue.done.isEmpty {
                        Text("No study blocks scheduled.").foregroundStyle(.secondary)
                    }
                    ForEach(today.queue.upcoming) { block in
                        blockRow(block, today: today, upcoming: true)
                    }
                }
                if !today.queue.done.isEmpty {
                    Section("Started") {
                        ForEach(today.queue.done) { block in
                            blockRow(block, today: today, upcoming: false)
                        }
                    }
                }
                let actGoals = today.goals.filter(\.isACT301)
                if !actGoals.isEmpty {
                    Section("ACT 301") {
                        ForEach(actGoals) { goal in
                            NavigationLink("Skill path") {
                                SkillPathView(goal: goal, progress: today.progress.first { $0.goalId == goal.id })
                            }
                            NavigationLink("Exam rehearsal") {
                                RehearsalView(goal: goal, address: address)
                            }
                        }
                    }
                }
            }
            if loading {
                ProgressView().accessibilityLabel("Loading study blocks")
            }
        }
        .refreshable { if !loading { await load() } }
    }

    private func blockRow(_ block: StudyBlock, today: Today, upcoming: Bool) -> some View {
        let goal = today.goal(for: block)
        let skill = goal?.skills.first { $0.id == block.skillId }
        return VStack(alignment: .leading, spacing: 6) {
            Text(goal?.courseName ?? "Study block").font(.headline)
            if let skill { Text(skill.name) }
            if let parts = skill?.partLabels, !parts.isEmpty {
                Text(parts.joined(separator: " · ")).font(.subheadline)
            }
            HStack {
                Text("\(block.minutes) min")
                if let deadline = block.deadline {
                    Text("Due \(deadline.formatted(date: .abbreviated, time: .omitted))")
                }
            }
            .font(.subheadline)
            .foregroundStyle(.secondary)
            HStack {
                Button(block.chatId == nil ? "Start" : "Resume") {
                    Task { await open(block) }
                }
                .buttonStyle(.borderedProminent)
                if upcoming {
                    Button("Skip") {
                        Task { await skip(block) }
                    }
                    .buttonStyle(.bordered)
                }
            }
            .disabled(loading)
        }
        .padding(.vertical, 4)
    }

    private func load() async {
        if let result = await request({ try await $0.today() }) { today = result }
    }

    private func open(_ block: StudyBlock) async {
        guard !loading else { return }
        if let result = await request({ try await $0.launch(block) }) { activeChat = result }
    }

    private func skip(_ block: StudyBlock) async {
        guard !loading else { return }
        if let result = await request({ api in
            try await api.skip(block)
            return try await api.today()
        }) { today = result }
    }

    private func request<Value>(_ operation: (LearnHarnessAPI) async throws -> Value) async -> Value? {
        requestGeneration += 1
        let generation = requestGeneration
        loading = true
        error = nil
        defer { if generation == requestGeneration { loading = false } }
        do {
            let result = try await operation(LearnHarnessAPI(address: address))
            try Task.checkCancellation()
            if generation == requestGeneration { return result }
        } catch is CancellationError {
        } catch {
            if generation == requestGeneration { self.error = error.localizedDescription }
        }
        return nil
    }
}

struct SettingsView: View {
    @Environment(\.dismiss) private var dismiss
    @Binding var address: String
    @State private var draft = ""
    @State private var validation: String?

    var body: some View {
        NavigationStack {
            Form {
                Section("Mac address") {
                    TextField("https://my-mac.my-tailnet.ts.net", text: $draft)
                        .textContentType(.URL)
                        .keyboardType(.URL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .accessibilityLabel("Mac Tailscale HTTPS address")
                    if let validation { Text(validation).foregroundStyle(.red) }
                }
            }
            .navigationTitle("Settings")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") {
                        let value = draft.trimmingCharacters(in: .whitespacesAndNewlines)
                        do {
                            if !value.isEmpty { _ = try LearnHarnessAPI(address: value) }
                            address = value
                            dismiss()
                        } catch {
                            validation = error.localizedDescription
                        }
                    }
                }
            }
            .onAppear { draft = address }
        }
    }
}

struct SkillPathView: View {
    let goal: StudyGoal
    let progress: GoalProgress?

    var body: some View {
        List(goal.skills.sorted { $0.order < $1.order }) { skill in
            VStack(alignment: .leading, spacing: 4) {
                Text(skill.name).font(.headline)
                if let description = skill.description { Text(description) }
                Text(skill.partLabels.joined(separator: " · "))
                    .foregroundStyle(.secondary)
                if let status = progress?.skills.first(where: { $0.skillId == skill.id })?.status {
                    Text(status.capitalized).font(.subheadline).foregroundStyle(.secondary)
                }
            }
        }
        .navigationTitle("ACT 301 Skill Path")
        .navigationBarTitleDisplayMode(.inline)
    }
}
