import React, { useMemo, useState } from 'react';
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import * as z from "zod";
import { 
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Calendar } from "@/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { CalendarIcon, ClipboardList } from "lucide-react";
import { EquipmentType, Task, TaskPriority } from '@/types';
import { useAuth } from '@/hooks/useAuth';
import { mockUsers } from '@/data/mockData';
import { isApiConfigured } from '@/lib/apiClient';
import { useCompanyAssignees } from '@/hooks/useAssigneeName';
import { format } from 'date-fns';
import { da } from 'date-fns/locale';
import { cn } from "@/lib/utils";

// Form schema for task
const taskFormSchema = z.object({
  title: z.string().min(3, { message: "Titlen skal være mindst 3 tegn." }),
  description: z.string().min(5, { message: "Beskrivelsen skal være mindst 5 tegn." }),
  equipmentType: z.enum(["truck", "crane", "winch", "hooklift"] as const),
  dueDate: z.date({
    required_error: "Vælg venligst en deadline.",
  }),
  assignedTo: z.string().optional(),
  status: z.enum(["awaiting-parts", "ready-for-repair", "pending"] as const).optional(),
  priority: z.enum(["low", "medium", "high", "critical"] as const).optional(),
});

export type TaskFormValues = z.infer<typeof taskFormSchema>;

interface TaskFormProps {
  machineId: string;
  onSubmit: (data: Task) => void | boolean | Promise<void | boolean>;
}

const TaskForm: React.FC<TaskFormProps> = ({
  machineId,
  onSubmit,
}) => {
  const { user } = useAuth();
  const apiMode = isApiConfigured();
  const companyAssignees = useCompanyAssignees(apiMode);
  const [isCalendarOpen, setIsCalendarOpen] = useState(false);
  
  // Initialize form
  const form = useForm<TaskFormValues>({
    resolver: zodResolver(taskFormSchema),
    defaultValues: {
      title: "",
      description: "",
      equipmentType: "truck",
      assignedTo: user?.id || "",
      status: "ready-for-repair",
      priority: "medium",
    },
  });

  const handleSubmit = async (values: TaskFormValues) => {
    const id = `task-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`;
    const newTask: Task = {
      id,
      title: values.title,
      description: values.description,
      equipmentType: values.equipmentType,
      dueDate: values.dueDate.toISOString(),
      status: values.status || 'ready-for-repair',
      priority: (values.priority as TaskPriority) || 'medium',
      assignedTo: values.assignedTo || undefined,
    };
    
    const saved = await onSubmit(newTask);
    if (saved === false) return;

    form.reset({
      title: "",
      description: "",
      equipmentType: "truck",
      dueDate: undefined,
      assignedTo: user?.id || "",
      status: "ready-for-repair",
      priority: "medium",
    });
  };

  // Get the equipment type name in Danish
  const getEquipmentTypeName = (type: EquipmentType): string => {
    switch (type) {
      case 'truck': return 'Lastbil';
      case 'crane': return 'Kran';
      case 'winch': return 'Spil';
      case 'hooklift': return 'Kroghejs';
      default: return type;
    }
  };

  // Same people TaskDialog offers; assignments are stored by user id.
  const users = useMemo(() => {
    const assignable = ['driver', 'mechanic', 'technician', 'blacksmith', 'admin'];
    const source = apiMode
      ? companyAssignees
          .filter((u) => assignable.includes(u.role) || (user && u.id === user.id))
          .map((u) => ({ id: u.id, name: u.name }))
      : mockUsers
          .filter(u => assignable.includes(u.role))
          .map(u => ({ id: u.id, name: u.name }));
    if (user && !source.some(u => u.id === user.id)) {
      source.unshift({ id: user.id, name: user.name });
    }
    return source;
  }, [apiMode, companyAssignees, user]);

  return (
    <div className="space-y-4 p-6 border rounded-lg bg-card shadow-sm">
      <div className="flex items-center space-x-2">
        <ClipboardList className="h-5 w-5 text-primary" />
        <h3 className="text-lg font-medium">Opret Ny Opgave</h3>
      </div>
      
      <Form {...form}>
        <form onSubmit={form.handleSubmit(handleSubmit)} className="space-y-4">
          <FormField
            control={form.control}
            name="title"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Titel</FormLabel>
                <FormControl>
                  <Input placeholder="Indtast titel på opgaven" {...field} />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          
          <FormField
            control={form.control}
            name="description"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Beskrivelse</FormLabel>
                <FormControl>
                  <Textarea 
                    placeholder="Beskriv opgaven..." 
                    className="min-h-[80px]"
                    {...field} 
                  />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <FormField
              control={form.control}
              name="equipmentType"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Udstyrstype</FormLabel>
                  <Select
                    onValueChange={field.onChange}
                    defaultValue={field.value}
                  >
                    <FormControl>
                      <SelectTrigger>
                        <SelectValue placeholder="Vælg udstyr" />
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      <SelectItem value="truck">{getEquipmentTypeName('truck')}</SelectItem>
                      <SelectItem value="crane">{getEquipmentTypeName('crane')}</SelectItem>
                      <SelectItem value="winch">{getEquipmentTypeName('winch')}</SelectItem>
                      <SelectItem value="hooklift">{getEquipmentTypeName('hooklift')}</SelectItem>
                    </SelectContent>
                  </Select>
                  <FormMessage />
                </FormItem>
              )}
            />
            
            <FormField
              control={form.control}
              name="dueDate"
              render={({ field }) => (
                <FormItem className="flex flex-col">
                  <FormLabel>Deadline</FormLabel>
                  <Popover open={isCalendarOpen} onOpenChange={setIsCalendarOpen}>
                    <PopoverTrigger asChild>
                      <FormControl>
                        <Button
                          variant={"outline"}
                          className={cn(
                            "w-full pl-3 text-left font-normal",
                            !field.value && "text-muted-foreground"
                          )}
                        >
                          {field.value ? (
                            format(field.value, "PPP", { locale: da })
                          ) : (
                            <span>Vælg dato</span>
                          )}
                          <CalendarIcon className="ml-auto h-4 w-4 opacity-50" />
                        </Button>
                      </FormControl>
                    </PopoverTrigger>
                    <PopoverContent className="w-auto p-0" align="start">
                      <Calendar
                        mode="single"
                        selected={field.value}
                        onSelect={(date) => {
                          field.onChange(date);
                          setIsCalendarOpen(false);
                        }}
                        initialFocus
                      />
                    </PopoverContent>
                  </Popover>
                  <FormMessage />
                </FormItem>
              )}
            />
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <FormField
              control={form.control}
              name="status"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Status</FormLabel>
                  <Select
                    onValueChange={field.onChange}
                    defaultValue={field.value}
                  >
                    <FormControl>
                      <SelectTrigger>
                        <SelectValue placeholder="Vælg status" />
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      <SelectItem value="awaiting-parts">Afventer reservedele</SelectItem>
                      <SelectItem value="ready-for-repair">Klar til reparation</SelectItem>
                      <SelectItem value="pending">Afventer</SelectItem>
                    </SelectContent>
                  </Select>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="priority"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Prioritet</FormLabel>
                  <Select
                    onValueChange={field.onChange}
                    defaultValue={field.value}
                  >
                    <FormControl>
                      <SelectTrigger>
                        <SelectValue placeholder="Vælg prioritet" />
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      <SelectItem value="low">Lav</SelectItem>
                      <SelectItem value="medium">Mellem</SelectItem>
                      <SelectItem value="high">Høj</SelectItem>
                      <SelectItem value="critical">Kritisk</SelectItem>
                    </SelectContent>
                  </Select>
                  <FormMessage />
                </FormItem>
              )}
            />
          </div>
          
          <FormField
            control={form.control}
            name="assignedTo"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Tildel til (valgfrit)</FormLabel>
                <FormControl>
                  {users.some(u => u.id === form.watch('assignedTo')) ? (
                    <Select
                      onValueChange={(value) => form.setValue('assignedTo', value)}
                      value={form.watch('assignedTo')}
                    >
                      <SelectTrigger>
                        <SelectValue placeholder="Vælg person" />
                      </SelectTrigger>
                      <SelectContent>
                        {users.map((user) => (
                          <SelectItem key={user.id} value={user.id}>{user.name}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  ) : (
                    <Input
                      placeholder="Eller indtast navn manuelt"
                      value={form.watch('assignedTo')}
                      onChange={(e) => form.setValue('assignedTo', e.target.value)}
                    />
                  )}
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          
          <Button type="submit" className="w-full">
            Opret Opgave
          </Button>
        </form>
      </Form>
    </div>
  );
};

export default TaskForm;
